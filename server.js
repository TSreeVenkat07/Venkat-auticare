const express = require('express');
const WebSocket = require('ws');
const sqlite3 = require('sqlite3').verbose();
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const bodyParser = require('body-parser');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const DATABASE_PATH = process.env.DATABASE_PATH || './database.sqlite';

// ============================================================================
// MIDDLEWARE SETUP
// ============================================================================

// Security headers
app.use(helmet({
  contentSecurityPolicy: false, // Allow inline scripts for single-file frontend
}));

// CORS configuration
app.use(cors({
  origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  credentials: true
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5000, // Increase limit to 5000 requests per windowMs for GPS tracking
  message: 'Too many requests from this IP, please try again later.'
});
app.use('/api/', limiter);

// Compression
app.use(compression());

// Body parser
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Static files
app.use(express.static('public'));

// ============================================================================
// DATABASE INITIALIZATION
// ============================================================================

const db = new sqlite3.Database(DATABASE_PATH, (err) => {
  if (err) {
    console.error('Error opening database:', err.message);
    process.exit(1);
  }
  console.log('✓ Connected to SQLite database');
});

// Create tables
db.serialize(() => {
  // Room coordinates table
  db.run(`
    CREATE TABLE IF NOT EXISTS room_coordinates (
      room_id TEXT PRIMARY KEY,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      radius REAL DEFAULT 5,
      calibrated INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
    if (err) console.error('Error creating room_coordinates table:', err);
    else console.log('✓ Table room_coordinates ready');
  });

  // Users table
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT,
      role TEXT NOT NULL CHECK(role IN ('patient', 'caretaker')),
      current_latitude REAL,
      current_longitude REAL,
      last_location_update DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
    if (err) console.error('Error creating users table:', err);
    else console.log('✓ Table users ready');
  });

  // Requests table (with new need types)
  const createRequestsTable = `
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      user_name TEXT,
      need_id TEXT NOT NULL CHECK(need_id IN ('water', 'food', 'medicine', 'bathroom', 'help', 'comfort', 'emergency', 'chocolate', 'biscuits', 'snacks', 'toys', 'clothes', 'go_out', 'play', 'music', 'tv')),
      room TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'completed')),
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `;

  db.run(createRequestsTable, (err) => {
    if (err) console.error('Error creating requests table:', err);
    else {
      console.log('✓ Table requests ready');
      checkAndMigrateRequestsTable();
    }
  });

  // Interactions table (for AI learning)
  db.run(`
    CREATE TABLE IF NOT EXISTS interactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      need_id TEXT NOT NULL,
      room TEXT NOT NULL,
      hour INTEGER NOT NULL CHECK(hour >= 0 AND hour <= 23),
      day_of_week INTEGER NOT NULL CHECK(day_of_week >= 0 AND day_of_week <= 6),
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
    if (err) console.error('Error creating interactions table:', err);
    else console.log('✓ Table interactions ready');
  });

  // Pattern predictions table
  db.run(`
    CREATE TABLE IF NOT EXISTS pattern_predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      need_id TEXT NOT NULL,
      room TEXT NOT NULL,
      hour INTEGER NOT NULL CHECK(hour >= 0 AND hour <= 23),
      confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 100),
      frequency INTEGER NOT NULL,
      last_updated DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
    if (err) console.error('Error creating pattern_predictions table:', err);
    else console.log('✓ Table pattern_predictions ready');
  });
});

/**
 * Check if requests table needs migration (to support new need types)
 */
function checkAndMigrateRequestsTable() {
  db.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='requests'", (err, row) => {
    if (err || !row) return;

    // Check if new need types are in the schema
    if (!row.sql.includes('chocolate')) {
      console.log('⚠️ Detect old schema in requests table. Starting migration...');

      db.serialize(() => {
        // 1. Rename existing table
        db.run("ALTER TABLE requests RENAME TO requests_old");

        // 2. Create new table with updated schema
        db.run(`
          CREATE TABLE IF NOT EXISTS requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            user_name TEXT,
            need_id TEXT NOT NULL CHECK(need_id IN ('water', 'food', 'medicine', 'bathroom', 'help', 'comfort', 'emergency', 'chocolate', 'biscuits', 'snacks', 'toys', 'clothes', 'go_out', 'play', 'music', 'tv')),
            room TEXT NOT NULL,
            latitude REAL NOT NULL,
            longitude REAL NOT NULL,
            status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'completed')),
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id)
          )
        `);

        // 3. Copy data
        db.run(`
          INSERT INTO requests (id, user_id, user_name, need_id, room, latitude, longitude, status, timestamp)
          SELECT id, user_id, user_name, need_id, room, latitude, longitude, status, timestamp FROM requests_old
        `, (err) => {
          if (err) {
            console.error('❌ Migration failed during data copy:', err);
            // Rollback might be needed here in a real production env, but for now we log error
          } else {
            // 4. Drop old table
            db.run("DROP TABLE requests_old", (err) => {
              if (err) console.error('Error dropping old table:', err);
              else console.log('✅ Schema migration successful: Added new need types support');
            });
          }
        });
      });
    }
  });
}

// ============================================================================
// HAVERSINE DISTANCE FORMULA
// ============================================================================

/**
 * Calculate distance between two GPS coordinates using Haversine formula
 * @param {number} lat1 - Latitude of point 1
 * @param {number} lon1 - Longitude of point 1
 * @param {number} lat2 - Latitude of point 2
 * @param {number} lon2 - Longitude of point 2
 * @returns {number} Distance in meters
 */
function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3; // Earth radius in meters
  const φ1 = lat1 * Math.PI / 180;
  const φ2 = lat2 * Math.PI / 180;
  const Δφ = (lat2 - lat1) * Math.PI / 180;
  const Δλ = (lon2 - lon1) * Math.PI / 180;

  const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) *
    Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c; // Returns distance in meters
}

// ============================================================================
// GPS CALIBRATION ENDPOINTS
// ============================================================================

/**
 * POST /api/location/calibrate
 * Save room GPS coordinates
 */
app.post('/api/location/calibrate', (req, res) => {
  const { room, latitude, longitude, radius = 50000 } = req.body; // 50km radius for IP-based geolocation

  // Validation
  if (!room || typeof latitude !== 'number' || typeof longitude !== 'number') {
    return res.status(400).json({ error: 'Invalid input. Required: room (string), latitude (number), longitude (number)' });
  }

  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return res.status(400).json({ error: 'Invalid coordinates. Latitude must be -90 to 90, longitude must be -180 to 180' });
  }

  // Insert or replace room coordinates
  db.run(
    `INSERT OR REPLACE INTO room_coordinates (room_id, latitude, longitude, radius, calibrated) 
     VALUES (?, ?, ?, ?, 1)`,
    [room, latitude, longitude, radius],
    function (err) {
      if (err) {
        console.error('Error calibrating room:', err);
        return res.status(500).json({ error: 'Database error' });
      }

      res.json({
        success: true,
        room,
        coordinates: { latitude, longitude, radius }
      });
    }
  );
});

/**
 * GET /api/location/status
 * Get calibration progress
 */
app.get('/api/location/status', (req, res) => {
  db.all('SELECT * FROM room_coordinates', [], (err, rows) => {
    if (err) {
      console.error('Error fetching calibration status:', err);
      return res.status(500).json({ error: 'Database error' });
    }

    const totalRooms = 4; // Living Room, Kitchen, Bedroom, Bathroom
    const calibratedRooms = rows.filter(r => r.calibrated === 1).length;
    const progress = (calibratedRooms / totalRooms) * 100;

    res.json({
      rooms: rows,
      totalRooms,
      calibratedRooms,
      progress
    });
  });
});

/**
 * DELETE /api/location/calibrate
 * Reset all room calibrations
 */
app.delete('/api/location/calibrate', (req, res) => {
  db.run('DELETE FROM room_coordinates', [], function (err) {
    if (err) {
      console.error('Error resetting calibrations:', err);
      return res.status(500).json({ error: 'Database error' });
    }

    res.json({
      success: true,
      message: 'All room calibrations reset',
      deletedCount: this.changes
    });
  });
});

/**
 * POST /api/location/detect
 * Detect current room from GPS coordinates
 */
app.post('/api/location/detect', (req, res) => {
  const { latitude, longitude, accuracy } = req.body;

  // Validation
  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    return res.status(400).json({ error: 'Invalid coordinates' });
  }

  // Get all calibrated rooms
  db.all('SELECT * FROM room_coordinates WHERE calibrated = 1', [], (err, rooms) => {
    if (err) {
      console.error('Error fetching rooms:', err);
      return res.status(500).json({ error: 'Database error' });
    }

    if (rooms.length === 0) {
      return res.json({ room: null, message: 'No rooms calibrated yet' });
    }

    // Calculate dynamic detection threshold based on GPS accuracy
    // Better accuracy = tighter threshold, worse accuracy = looser threshold
    let detectionThreshold;
    if (accuracy && accuracy <= 10) {
      detectionThreshold = 15; // Excellent accuracy: 15m threshold
    } else if (accuracy && accuracy <= 20) {
      detectionThreshold = 30; // Good accuracy: 30m threshold
    } else if (accuracy && accuracy <= 50) {
      detectionThreshold = 60; // Poor accuracy: 60m threshold
    } else {
      detectionThreshold = 100; // Very poor accuracy: 100m threshold
    }

    // Calculate distances to all rooms
    const distances = rooms.map(room => ({
      room_id: room.room_id,
      distance: calculateDistance(latitude, longitude, room.latitude, room.longitude),
      radius: room.radius
    }));

    // Sort by distance
    distances.sort((a, b) => a.distance - b.distance);
    const closest = distances[0];

    // Only return room if within detection threshold
    if (closest.distance <= detectionThreshold) {
      res.json({
        room: closest.room_id,
        distance: Math.round(closest.distance * 10) / 10,
        threshold: detectionThreshold,
        allRooms: distances.map(d => ({
          room: d.room_id,
          distance: Math.round(d.distance * 10) / 10
        }))
      });
    } else {
      // Not close enough to any room
      res.json({
        room: null,
        closest: closest.room_id,
        distance: Math.round(closest.distance * 10) / 10,
        threshold: detectionThreshold,
        message: `Not within ${detectionThreshold}m of any calibrated room`
      });
    }
  });
});

/**
 * POST /api/location/update
 * Update user's current location
 */
app.post('/api/location/update', (req, res) => {
  const { userId, latitude, longitude, room } = req.body;

  if (!userId || typeof latitude !== 'number' || typeof longitude !== 'number') {
    return res.status(400).json({ error: 'Invalid input' });
  }

  db.run(
    `INSERT OR REPLACE INTO users (id, role, current_latitude, current_longitude, last_location_update) 
     VALUES (?, 'patient', ?, ?, CURRENT_TIMESTAMP)`,
    [userId, latitude, longitude],
    function (err) {
      if (err) {
        console.error('Error updating location:', err);
        return res.status(500).json({ error: 'Database error' });
      }

      // Broadcast location update via WebSocket
      broadcastToCaretakers({
        type: 'location_update',
        userId,
        room,
        latitude,
        longitude,
        timestamp: new Date().toISOString()
      });

      res.json({ success: true });
    }
  );
});

// ============================================================================
// REQUEST MANAGEMENT ENDPOINTS
// ============================================================================

/**
 * GET /api/requests
 * Fetch recent requests
 */
app.get('/api/requests', (req, res) => {
  const { status, limit = 50 } = req.query;

  let query = 'SELECT * FROM requests';
  const params = [];

  if (status) {
    query += ' WHERE status = ?';
    params.push(status);
  }

  query += ' ORDER BY timestamp DESC LIMIT ?';
  params.push(parseInt(limit));

  db.all(query, params, (err, rows) => {
    if (err) {
      console.error('Error fetching requests:', err);
      return res.status(500).json({ error: 'Database error' });
    }

    res.json(rows);
  });
});

/**
 * POST /api/requests
 * Create new need request
 */
app.post('/api/requests', (req, res) => {
  const { userId, userName, needId, room, latitude, longitude } = req.body;

  // Validation
  const validNeeds = ['water', 'food', 'medicine', 'bathroom', 'help', 'comfort', 'emergency', 'chocolate', 'biscuits', 'snacks', 'toys', 'clothes', 'go_out', 'play', 'music', 'tv'];
  if (!userId || !needId || !room || typeof latitude !== 'number' || typeof longitude !== 'number') {
    return res.status(400).json({ error: 'Invalid input' });
  }

  if (!validNeeds.includes(needId)) {
    return res.status(400).json({ error: 'Invalid need_id' });
  }

  // Use server system time for accurate timestamps
  const now = new Date();
  const serverTimestamp = now.toISOString();
  const hour = now.getHours();
  const dayOfWeek = now.getDay();

  // Insert request with server system time
  db.run(
    `INSERT INTO requests (user_id, user_name, need_id, room, latitude, longitude, status, timestamp) 
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [userId, userName, needId, room, latitude, longitude, serverTimestamp],
    function (err) {
      if (err) {
        console.error('Error creating request:', err);
        return res.status(500).json({ error: 'Database error' });
      }

      const requestId = this.lastID;

      // Record interaction for AI learning with server system time
      db.run(
        `INSERT INTO interactions (need_id, room, hour, day_of_week, timestamp) 
         VALUES (?, ?, ?, ?, ?)`,
        [needId, room, hour, dayOfWeek, serverTimestamp],
        (err) => {
          if (err) console.error('Error recording interaction:', err);
        }
      );

      const request = {
        id: requestId,
        user_id: userId,
        user_name: userName,
        need_id: needId,
        room,
        latitude,
        longitude,
        status: 'pending',
        timestamp: serverTimestamp
      };

      // Broadcast to caretakers via WebSocket
      broadcastToCaretakers({
        type: 'new_request',
        request
      });

      res.json(request);
    }
  );
});

/**
 * PUT /api/requests/:id
 * Update request status
 */
app.put('/api/requests/:id', (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  if (!status || !['pending', 'completed'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  db.run(
    'UPDATE requests SET status = ? WHERE id = ?',
    [status, id],
    function (err) {
      if (err) {
        console.error('Error updating request:', err);
        return res.status(500).json({ error: 'Database error' });
      }

      if (this.changes === 0) {
        return res.status(404).json({ error: 'Request not found' });
      }

      // Broadcast update via WebSocket
      broadcastToCaretakers({
        type: 'request_updated',
        requestId: parseInt(id),
        status
      });

      res.json({ success: true, id: parseInt(id), status });
    }
  );
});

// ============================================================================
// AI PATTERN LEARNING ENDPOINTS
// ============================================================================

/**
 * GET /api/patterns/predictions
 * Get current AI predictions
 */
app.get('/api/patterns/predictions', (req, res) => {
  const currentHour = new Date().getHours();

  db.all(
    `SELECT * FROM pattern_predictions 
     WHERE confidence >= 70 
     AND ABS(hour - ?) <= 3
     ORDER BY confidence DESC`,
    [currentHour],
    (err, rows) => {
      if (err) {
        console.error('Error fetching predictions:', err);
        return res.status(500).json({ error: 'Database error' });
      }

      // Calculate urgency
      const predictions = rows.map(p => {
        const timeDiff = Math.abs(p.hour - currentHour);
        let urgency = 'low';
        if (timeDiff <= 1) urgency = 'imminent';
        else if (timeDiff <= 2) urgency = 'high';
        else urgency = 'medium';

        return {
          ...p,
          urgency
        };
      });

      // Sort by urgency then confidence
      const urgencyOrder = { imminent: 0, high: 1, medium: 2, low: 3 };
      predictions.sort((a, b) => {
        if (urgencyOrder[a.urgency] !== urgencyOrder[b.urgency]) {
          return urgencyOrder[a.urgency] - urgencyOrder[b.urgency];
        }
        return b.confidence - a.confidence;
      });

      res.json({ predictions });
    }
  );
});

/**
 * GET /api/patterns/status
 * Get AI learning status
 */
app.get('/api/patterns/status', (req, res) => {
  db.get(
    `SELECT 
       COUNT(*) as totalInteractions,
       COUNT(DISTINCT DATE(timestamp)) as daysCollected
     FROM interactions`,
    [],
    (err, row) => {
      if (err) {
        console.error('Error fetching pattern status:', err);
        return res.status(500).json({ error: 'Database error' });
      }

      db.get(
        'SELECT COUNT(*) as activePatterns FROM pattern_predictions WHERE confidence >= 70',
        [],
        (err2, row2) => {
          if (err2) {
            console.error('Error fetching active patterns:', err2);
            return res.status(500).json({ error: 'Database error' });
          }

          res.json({
            ready: row.daysCollected >= 2,
            daysCollected: row.daysCollected,
            totalInteractions: row.totalInteractions,
            activePatterns: row2.activePatterns
          });
        }
      );
    }
  );
});

/**
 * Reusable function: Analyze interaction patterns and update predictions
 * Called automatically every hour and on server startup
 */
function runPatternAnalysis() {
  console.log(`🧠 [${new Date().toLocaleTimeString()}] Running AI pattern analysis...`);

  // Find patterns: need_id + room + hour with at least 2 occurrences in last 7 days
  db.all(
    `SELECT 
       need_id, 
       room, 
       hour,
       COUNT(*) as frequency
     FROM interactions
     WHERE timestamp > datetime('now', '-7 days')
     GROUP BY need_id, room, hour
     HAVING COUNT(*) >= 2
     ORDER BY frequency DESC`,
    [],
    (err, patterns) => {
      if (err) {
        console.error('Error analyzing patterns:', err);
        return;
      }

      // Update pattern_predictions table
      db.run('DELETE FROM pattern_predictions', (err) => {
        if (err) console.error('Error clearing predictions:', err);

        patterns.forEach(pattern => {
          const confidence = Math.min(95, (pattern.frequency / 7) * 100); // Max 95% confidence

          db.run(
            `INSERT INTO pattern_predictions (need_id, room, hour, confidence, frequency) 
             VALUES (?, ?, ?, ?, ?)`,
            [pattern.need_id, pattern.room, pattern.hour, confidence, pattern.frequency],
            (err) => {
              if (err) console.error('Error inserting prediction:', err);
            }
          );
        });

        console.log(`🧠 Analysis complete: ${patterns.length} patterns found`);

        // Broadcast updated predictions to caretakers
        if (patterns.length > 0) {
          broadcastToCaretakers({
            type: 'predictions_updated',
            count: patterns.length
          });
        }
      });
    }
  );
}

/**
 * GET /api/patterns/analysis
 * Manually trigger pattern analysis (also runs automatically)
 */
app.get('/api/patterns/analysis', (req, res) => {
  runPatternAnalysis();
  res.json({ message: 'Pattern analysis triggered', timestamp: new Date().toISOString() });
});

// ============================================================================
// HEALTH CHECK
// ============================================================================

/**
 * GET /api/health
 * System health check
 */
app.get('/api/health', (req, res) => {
  const uptime = process.uptime();
  const wsClientCount = wss ? wss.clients.size : 0;

  db.get('SELECT 1', [], (err) => {
    res.json({
      status: 'healthy',
      database: err ? 'disconnected' : 'connected',
      websocket: `${wsClientCount} clients`,
      uptime: Math.round(uptime * 10) / 10
    });
  });
});

// ============================================================================
// WEBSOCKET SERVER
// ============================================================================

const server = app.listen(PORT, () => {
  console.log(`\n🚀 CareConnect GPS Server running on http://localhost:${PORT}`);
  console.log(`📡 WebSocket server ready`);
  console.log(`💾 Database: ${DATABASE_PATH}`);
  console.log(`🧠 AI pattern analysis: runs every hour`);
  console.log(`🕐 Server time: ${new Date().toLocaleString()}\n`);

  // Run AI pattern analysis on startup (after 5 seconds to let DB initialize)
  setTimeout(() => {
    runPatternAnalysis();
  }, 5000);

  // Schedule AI pattern analysis every hour
  setInterval(() => {
    runPatternAnalysis();
  }, 60 * 60 * 1000); // Every 1 hour
});

const wss = new WebSocket.Server({ server });
const clients = new Map(); // clientId -> { ws, role, userId }

wss.on('connection', (ws) => {
  const clientId = Date.now() + Math.random();
  clients.set(clientId, { ws, role: null, userId: null });
  console.log(`✓ WebSocket client connected (${clients.size} total)`);

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      const client = clients.get(clientId);

      if (data.type === 'register') {
        client.role = data.role;
        client.userId = data.userId;
        console.log(`✓ Client registered as ${data.role} (userId: ${data.userId})`);
      }

      if (data.type === 'location_update') {
        // Broadcast to all caretakers
        broadcastToCaretakers({
          type: 'location_update',
          userId: data.userId,
          room: data.room,
          latitude: data.latitude,
          longitude: data.longitude,
          timestamp: new Date().toISOString()
        });
      }
    } catch (err) {
      console.error('Error parsing WebSocket message:', err);
    }
  });

  ws.on('close', () => {
    clients.delete(clientId);
    console.log(`✗ WebSocket client disconnected (${clients.size} remaining)`);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err);
  });
});

/**
 * Broadcast message to all connected caretakers
 */
function broadcastToCaretakers(message) {
  clients.forEach((client) => {
    if (client.role === 'caretaker' && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(message));
    }
  });
}

// ============================================================================
// GRACEFUL SHUTDOWN
// ============================================================================

process.on('SIGINT', () => {
  console.log('\n\n🛑 Shutting down gracefully...');

  wss.clients.forEach((ws) => {
    ws.close();
  });

  db.close((err) => {
    if (err) console.error('Error closing database:', err);
    else console.log('✓ Database closed');
    process.exit(0);
  });
});
