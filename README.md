# CareConnect GPS 🛰️

> GPS-enabled autism assistance web application for real-time patient-caretaker communication

## 🌟 Features

- **🛰️ Automatic Room Detection**: One-time GPS calibration enables continuous automatic room tracking
- **💬 One-Click Communication**: Patients can request needs (water, food, medicine, etc.) with a single tap
- **⚡ Real-Time Updates**: WebSocket-powered instant notifications to caretakers (<1 second latency)
- **🧠 AI Pattern Learning**: Learns patient routines and predicts needs proactively
- **📱 Mobile-First Design**: Optimized for mobile devices with best GPS accuracy
- **🎨 Accessible Interface**: Large buttons, high contrast, and clear visual feedback

## 🚀 Quick Start

### Prerequisites

- Node.js 18+ installed
- Modern web browser with GPS support
- HTTPS for production (GPS requires secure origin)

### Installation

```bash
# Clone or navigate to project directory
cd vcl

# Install dependencies
npm install

# Start the server
npm start
```

The application will be available at `http://localhost:3000`

### Development Mode

```bash
# Start with auto-reload
npm run dev
```

## 📖 How It Works

### 1. GPS Calibration (One-Time Setup)

**Patient walks to each room once:**

1. Open the app and select "I Need Assistance"
2. Allow GPS permissions when prompted
3. Click "📍 Calibrate Rooms"
4. Walk to Living Room → Tap "Living Room" button
5. Walk to Kitchen → Tap "Kitchen" button
6. Walk to Bedroom → Tap "Bedroom" button
7. Walk to Bathroom → Tap "Bathroom" button

**Result**: GPS coordinates saved for each room with 5-meter detection radius

### 2. Automatic Tracking

- App uses `navigator.geolocation.watchPosition()` for continuous monitoring
- Updates every 3 seconds automatically
- Calculates distance to all calibrated rooms using Haversine formula
- Detects which room patient is in (within 5-meter radius)
- Updates location display in real-time

### 3. Need Communication

**Patient Side:**
1. Current room automatically detected and displayed
2. Tap any need button (💧 Water, 🍽️ Food, 💊 Medicine, etc.)
3. Request sent instantly with GPS coordinates

**Caretaker Side:**
1. Receives notification in <1 second via WebSocket
2. Sees request with emoji, room, GPS coordinates, and timestamp
3. Clicks "✓ Complete" when fulfilled

### 4. AI Pattern Learning

**After 2-3 days of data:**
- System analyzes interaction patterns
- Identifies recurring needs at specific times/locations
- Displays predictions on caretaker dashboard
- Example: "💧 Water - Living Room • Usually at 3:00 PM • 95% confidence"

## 🏗️ Architecture

### Technology Stack

**Backend:**
- Node.js 18+ with Express.js
- SQLite3 database (5 tables)
- WebSocket server (ws library)
- Security: Helmet, CORS, rate limiting

**Frontend:**
- Single HTML file (1,224 lines)
- Pure JavaScript (no frameworks)
- HTML5 Geolocation API
- WebSocket API for real-time updates
- Responsive CSS with dark theme

### File Structure

```
vcl/
├── server.js              # Backend server (736 lines)
├── public/
│   └── index.html        # Frontend SPA (1,224 lines)
├── package.json          # Dependencies
├── .env                  # Configuration
├── .gitignore           # Git exclusions
├── README.md            # This file
└── database.sqlite      # Auto-created on first run
```

### Database Schema

**5 Tables:**

1. **room_coordinates**: GPS calibration data
   - room_id, latitude, longitude, radius, calibrated

2. **users**: User profiles and current location
   - id, role, current_latitude, current_longitude, last_location_update

3. **requests**: Need requests
   - id, user_id, need_id, room, latitude, longitude, status, timestamp

4. **interactions**: AI learning data
   - need_id, room, hour, day_of_week, timestamp

5. **pattern_predictions**: AI predictions
   - need_id, room, hour, confidence, frequency

## 🔌 API Endpoints

### GPS Endpoints

```
POST /api/location/calibrate    # Save room GPS coordinates
POST /api/location/detect       # Detect current room from coordinates
GET  /api/location/status       # Get calibration progress
POST /api/location/update       # Update user's current location
```

### Request Endpoints

```
GET  /api/requests              # Fetch recent requests
POST /api/requests              # Create new need request
PUT  /api/requests/:id          # Update request status
```

### AI Pattern Endpoints

```
GET  /api/patterns/predictions  # Get current AI predictions
GET  /api/patterns/status       # Get AI learning status
GET  /api/patterns/analysis     # Analyze patterns and update predictions
```

### Health Check

```
GET  /api/health                # System health status
```

## 🔒 Security Features

- **Helmet.js**: Security headers (XSS protection, content security policy)
- **CORS**: Cross-origin resource sharing configuration
- **Rate Limiting**: 100 requests per 15 minutes per IP
- **Input Validation**: All endpoints validate input data
- **HTTPS Required**: GPS API only works on secure origins in production

## 🌐 Deployment

### Environment Variables

Create a `.env` file:

```env
PORT=3000
NODE_ENV=production
DATABASE_PATH=./database.sqlite
CORS_ORIGIN=https://yourdomain.com
```

### Production Requirements

1. **HTTPS Certificate**: Required for GPS API
   - Use Let's Encrypt (free)
   - Configure SSL in reverse proxy

2. **Process Manager**: Keep server running
   ```bash
   npm install -g pm2
   pm2 start server.js --name careconnect
   pm2 save
   pm2 startup
   ```

3. **Reverse Proxy**: Use Nginx
   ```nginx
   server {
       listen 443 ssl;
       server_name yourdomain.com;
       
       ssl_certificate /path/to/cert.pem;
       ssl_certificate_key /path/to/key.pem;
       
       location / {
           proxy_pass http://localhost:3000;
           proxy_http_version 1.1;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection 'upgrade';
           proxy_set_header Host $host;
       }
   }
   ```

4. **Database Backups**: Daily automated backups
   ```bash
   # Add to crontab
   0 2 * * * cp /path/to/database.sqlite /path/to/backups/database-$(date +\%Y\%m\%d).sqlite
   ```

## 📱 Usage Tips

### For Best GPS Accuracy

- Use on mobile devices (better GPS than laptops)
- Enable high accuracy mode in device settings
- Calibrate outdoors or near windows when possible
- Allow GPS to stabilize (wait 10-20 seconds) before calibrating

### Troubleshooting

**GPS not working:**
- Check browser permissions (allow location access)
- Ensure HTTPS in production (required by browsers)
- Try refreshing the page
- Check if device has GPS capability

**Room detection inaccurate:**
- Recalibrate rooms with better GPS signal
- Adjust detection radius if needed (default: 5 meters)
- Indoor GPS can vary (2-50m accuracy depending on environment)

**WebSocket disconnected:**
- App auto-reconnects every 3 seconds
- Check server is running
- Verify firewall allows WebSocket connections

## 🧪 Testing

### Manual Testing Checklist

1. ✅ GPS calibration saves all 4 rooms
2. ✅ Room detection updates as you move
3. ✅ Patient request appears on caretaker dashboard in <1 second
4. ✅ Complete button marks request as completed
5. ✅ AI predictions appear after 2-3 days of data
6. ✅ WebSocket reconnects after server restart
7. ✅ Works on mobile devices
8. ✅ Responsive design on all screen sizes

### Health Check

```bash
curl http://localhost:3000/api/health
```

Expected response:
```json
{
  "status": "healthy",
  "database": "connected",
  "websocket": "2 clients",
  "uptime": 3600.5
}
```

## 🎯 Key Innovation

**First autism assistance app to use GPS for automatic room detection.**

Traditional apps require manual room selection. CareConnect uses one-time GPS calibration to automatically track patient location, eliminating the need for manual input and making communication faster and easier.

## 📄 License

MIT License

## 🤝 Support

For issues or questions, please check:
- GPS permissions are enabled
- HTTPS is configured for production
- Server is running and accessible
- Database file has write permissions

---

**Built with ❤️ for autism families**
