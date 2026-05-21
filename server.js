require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;
const ROOM_PASSWORD = process.env.ROOM_PASSWORD;
if (!ROOM_PASSWORD) {
    console.error("HATA: .env dosyasında ROOM_PASSWORD tanımlanmamış!");
    process.exit(1);
}
const ROOM_ID = 'voicelink-room';
const MAX_USERS = 2;

// Oda durumunu takip et
const roomUsers = new Map(); // socketId -> { username, joinedAt }

// Statik dosyaları sun
app.use(express.static(path.join(__dirname, 'public')));

// Ana sayfa
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Socket.IO bağlantı yönetimi
io.on('connection', (socket) => {
    console.log(`[+] Yeni bağlantı: ${socket.id}`);

    // Odaya katılma isteği
    socket.on('join-room', ({ username, password }) => {
        // Şifre kontrolü
        if (password !== ROOM_PASSWORD) {
            socket.emit('join-error', { message: 'Yanlış şifre! Erişim reddedildi.' });
            console.log(`[!] Yanlış şifre denemesi: ${username}`);
            return;
        }

        // Kullanıcı sayısı kontrolü
        if (roomUsers.size >= MAX_USERS) {
            socket.emit('join-error', { message: 'Oda dolu! Maksimum 2 kişi girebilir.' });
            console.log(`[!] Oda dolu, reddedildi: ${username}`);
            return;
        }

        // Aynı isimle bağlanan var mı kontrol et
        for (const [, user] of roomUsers) {
            if (user.username === username) {
                socket.emit('join-error', { message: 'Bu kullanıcı adı zaten kullanılıyor!' });
                return;
            }
        }

        // Odaya katıl
        socket.join(ROOM_ID);
        roomUsers.set(socket.id, {
            username,
            joinedAt: new Date().toISOString()
        });

        console.log(`[✓] ${username} odaya katıldı (${roomUsers.size}/${MAX_USERS})`);

        // Katılan kullanıcıya onay gönder
        socket.emit('join-success', {
            username,
            users: Array.from(roomUsers.entries()).map(([id, user]) => ({
                id,
                username: user.username,
                isMe: id === socket.id
            }))
        });

        // Odadaki diğer kullanıcılara bildir
        socket.to(ROOM_ID).emit('user-joined', {
            id: socket.id,
            username
        });
    });

    // WebRTC Signaling - Offer
    socket.on('webrtc-offer', ({ offer, targetId }) => {
        console.log(`[→] Offer: ${socket.id} -> ${targetId}`);
        io.to(targetId).emit('webrtc-offer', {
            offer,
            senderId: socket.id
        });
    });

    // WebRTC Signaling - Answer
    socket.on('webrtc-answer', ({ answer, targetId }) => {
        console.log(`[←] Answer: ${socket.id} -> ${targetId}`);
        io.to(targetId).emit('webrtc-answer', {
            answer,
            senderId: socket.id
        });
    });

    // WebRTC Signaling - ICE Candidate
    socket.on('webrtc-ice-candidate', ({ candidate, targetId }) => {
        io.to(targetId).emit('webrtc-ice-candidate', {
            candidate,
            senderId: socket.id
        });
    });

    // Konuşma durumu bildirimi (push-to-talk)
    socket.on('speaking-state', ({ isSpeaking }) => {
        socket.to(ROOM_ID).emit('user-speaking', {
            id: socket.id,
            isSpeaking
        });
    });

    // Bağlantı kesilmesi
    socket.on('disconnect', () => {
        const user = roomUsers.get(socket.id);
        if (user) {
            roomUsers.delete(socket.id);
            console.log(`[-] ${user.username} ayrıldı (${roomUsers.size}/${MAX_USERS})`);

            // Odadaki diğer kullanıcılara bildir
            io.to(ROOM_ID).emit('user-left', {
                id: socket.id,
                username: user.username
            });
        }
    });
});

// Sunucuyu başlat
server.listen(PORT, () => {
    console.log('');
    console.log('╔══════════════════════════════════════════════╗');
    console.log('║          🎧 VoiceLink Sesli Sohbet          ║');
    console.log('╠══════════════════════════════════════════════╣');
    console.log(`║  Yerel:   http://localhost:${PORT}             ║`);
    console.log(`║  Şifre:   ${ROOM_PASSWORD.substring(0, 20).padEnd(20)}             ║`);
    console.log('║  Max:     2 kullanıcı                       ║');
    console.log('╠══════════════════════════════════════════════╣');
    console.log('║  ngrok ile paylaşmak için:                  ║');
    console.log(`║  ngrok http ${PORT}                            ║`);
    console.log('╚══════════════════════════════════════════════╝');
    console.log('');
});
