// ===== app.js - Ana Uygulama Mantığı =====

(function () {
    'use strict';

    const ui = window.uiManager;
    const audio = window.audioManager;
    const webrtc = window.webrtcManager;

    let socket = null;
    let myUsername = '';
    let mySocketId = '';
    let pingInterval = null;

    // ===== Socket.IO Bağlantısı =====
    function connectSocket() {
        socket = io({
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionAttempts: 10
        });

        socket.on('connect', () => {
            console.log('[Socket] Bağlandı:', socket.id);
            ui.updateServerStatus(true);
        });

        socket.on('disconnect', () => {
            console.log('[Socket] Bağlantı kesildi');
            ui.updateServerStatus(false);
            ui.updateConnectionStatus('disconnected');
            stopPing();
        });

        socket.on('connect_error', () => {
            ui.updateServerStatus(false);
        });

        // Odaya katılma onayı
        socket.on('join-success', async ({ username, users }) => {
            myUsername = username;
            mySocketId = socket.id;

            ui.hideLoginError();
            ui.showScreen('room-screen');
            ui.updateConnectionStatus('connecting');

            // Mikrofon erişimi al
            try {
                await audio.init();
            } catch (err) {
                ui.showToast(err.message, '🚫', 5000);
                return;
            }

            // WebRTC başlat
            webrtc.init(socket);
            webrtc.onConnectionStateChange = (state) => {
                ui.updateConnectionStatus(state);
                if (state === 'connected') {
                    ui.showToast('Ses bağlantısı kuruldu!', '🎧');
                }
            };

            // Bant genişliği istatistikleri callback
            webrtc.onStatsUpdate = (stats) => {
                updateStatsPanel(stats);
            };

            // Kullanıcı kartlarını oluştur
            ui.clearUsers();
            users.forEach(user => {
                ui.addUser(user.id, user.username, user.isMe);
            });

            // Eğer odada başka birisi varsa, çağrı başlat
            const otherUser = users.find(u => !u.isMe);
            if (otherUser) {
                setTimeout(() => webrtc.startCall(otherUser.id), 500);
                audio.playNotification('connect');
            }

            // Ses seviyesi izlemeyi başlat
            audio.startLevelMonitor((level) => {
                ui.updateAudioLevel(mySocketId, level);

                // PTT modunda konuşma durumunu bildir
                if (audio.isSpeaking && level > 0.05) {
                    ui.setUserSpeaking(mySocketId, true);
                } else if (audio.pttMode) {
                    ui.setUserSpeaking(mySocketId, audio.isSpeaking);
                } else {
                    // Sürekli modda ses seviyesine göre
                    ui.setUserSpeaking(mySocketId, level > 0.08);
                }
            });

            // Ping ölçümü başlat
            startPing();
        });

        // Hata
        socket.on('join-error', ({ message }) => {
            ui.showLoginError(message);
            const btn = document.getElementById('join-btn');
            btn.disabled = false;
            btn.querySelector('span').textContent = 'Odaya Katıl';
        });

        // Yeni kullanıcı katıldı
        socket.on('user-joined', ({ id, username }) => {
            console.log(`[+] ${username} katıldı`);
            ui.addUser(id, username, false);
            ui.showToast(`${username} odaya katıldı`, '👋');
            audio.playNotification('connect');

            // Çağrı başlat (ilk giren başlatır)
            setTimeout(() => webrtc.startCall(id), 500);
        });

        // Kullanıcı ayrıldı
        socket.on('user-left', ({ id, username }) => {
            console.log(`[-] ${username} ayrıldı`);
            ui.removeUser(id);
            ui.showToast(`${username} ayrıldı`, '👋');
            ui.updateConnectionStatus('disconnected');
            audio.playNotification('disconnect');
            webrtc.close();
        });

        // Karşı tarafın konuşma durumu
        socket.on('user-speaking', ({ id, isSpeaking }) => {
            ui.setUserSpeaking(id, isSpeaking);
        });
    }

    // ===== Ping Ölçümü =====
    function startPing() {
        pingInterval = setInterval(() => {
            const start = Date.now();
            socket.volatile.emit('ping-check', () => {
                const ms = Date.now() - start;
                ui.updatePing(ms);
            });
        }, 3000);
    }

    function stopPing() {
        if (pingInterval) {
            clearInterval(pingInterval);
            pingInterval = null;
        }
    }

    // ===== Event Listeners =====
    function setupEventListeners() {
        // Giriş formu
        document.getElementById('login-form').addEventListener('submit', (e) => {
            e.preventDefault();
            const username = document.getElementById('username-input').value.trim();
            const password = document.getElementById('password-input').value;

            if (!username || !password) return;

            const btn = document.getElementById('join-btn');
            btn.disabled = true;
            btn.querySelector('span').textContent = 'Bağlanıyor...';
            ui.hideLoginError();

            socket.emit('join-room', { username, password });
        });

        // Şifre göster/gizle
        document.getElementById('toggle-password').addEventListener('click', () => {
            const input = document.getElementById('password-input');
            input.type = input.type === 'password' ? 'text' : 'password';
        });

        // Odadan ayrıl
        document.getElementById('leave-btn').addEventListener('click', () => {
            leaveRoom();
        });

        // Mikrofon toggle
        document.getElementById('mic-toggle').addEventListener('click', () => {
            const enabled = audio.toggleMic();
            ui.updateMicButton(enabled);
            if (!enabled) {
                socket.emit('speaking-state', { isSpeaking: false });
                ui.setUserSpeaking(mySocketId, false);
            }
        });

        // Hoparlör toggle
        document.getElementById('speaker-toggle').addEventListener('click', () => {
            const enabled = audio.toggleSpeaker();
            ui.updateSpeakerButton(enabled);
        });

        // Push-to-Talk butonu (mouse)
        const pttBtn = document.getElementById('ptt-btn');
        pttBtn.addEventListener('mousedown', (e) => {
            e.preventDefault();
            startPTT();
        });
        pttBtn.addEventListener('mouseup', () => stopPTT());
        pttBtn.addEventListener('mouseleave', () => stopPTT());

        // Push-to-Talk (touch - mobil)
        pttBtn.addEventListener('touchstart', (e) => {
            e.preventDefault();
            startPTT();
        });
        pttBtn.addEventListener('touchend', () => stopPTT());

        // Push-to-Talk (Space tuşu)
        let spaceDown = false;
        document.addEventListener('keydown', (e) => {
            // Giriş ekranındayken veya input alanındayken çalışmasın
            if (e.target.tagName === 'INPUT') return;
            if (e.code === 'Space' && !spaceDown && audio.pttMode) {
                e.preventDefault();
                spaceDown = true;
                startPTT();
            }
        });
        document.addEventListener('keyup', (e) => {
            if (e.code === 'Space' && spaceDown) {
                e.preventDefault();
                spaceDown = false;
                stopPTT();
            }
        });

        // Sürekli mod toggle
        document.getElementById('always-on-toggle').addEventListener('change', (e) => {
            const alwaysOn = e.target.checked;
            audio.setAlwaysOn(alwaysOn);
            ui.setPTTVisible(!alwaysOn);

            if (alwaysOn) {
                socket.emit('speaking-state', { isSpeaking: true });
                ui.showToast('Sürekli mikrofon modu açıldı', '🎤');
            } else {
                socket.emit('speaking-state', { isSpeaking: false });
                ui.setUserSpeaking(mySocketId, false);
                ui.showToast('Push-to-Talk modu aktif', '🔇');
            }
        });

        // Ses seviyesi slider
        document.getElementById('volume-slider').addEventListener('input', (e) => {
            audio.setVolume(parseInt(e.target.value));
        });

        // Mikrofon seviyesi slider
        document.getElementById('mic-gain-slider').addEventListener('input', (e) => {
            const value = parseInt(e.target.value);
            audio.setMicGain(value);
            document.getElementById('mic-gain-value').textContent = value + '%';
        });

        // İstatistik paneli toggle
        document.getElementById('stats-toggle').addEventListener('click', () => {
            const panel = document.getElementById('stats-panel');
            const btn = document.getElementById('stats-toggle');
            const isVisible = panel.style.display !== 'none';
            panel.style.display = isVisible ? 'none' : 'block';
            btn.classList.toggle('active', !isVisible);
        });

        // Ses kalitesi seçimi
        document.getElementById('quality-select').addEventListener('change', (e) => {
            const profile = e.target.value;
            webrtc.setQualityProfile(profile);
            const labels = {
                'ekonomik': '💰 Ekonomik (12kbps)',
                'dusuk': '📉 Düşük (16kbps)',
                'normal': '🎤 Normal (24kbps)',
                'yuksek': '🎧 Yüksek (32kbps)',
                'ultra': '💎 Ultra (64kbps)'
            };
            ui.showToast(`Ses kalitesi: ${labels[profile]}`, '🎵');
        });

        // Sayfa kapatılırken temizle
        window.addEventListener('beforeunload', () => {
            leaveRoom();
        });
    }

    function startPTT() {
        if (!audio.pttMode || !audio.micEnabled) return;
        audio.startTalking();
        ui.updatePTTButton(true);
        if (socket) socket.emit('speaking-state', { isSpeaking: true });
    }

    function stopPTT() {
        if (!audio.pttMode) return;
        audio.stopTalking();
        ui.updatePTTButton(false);
        if (socket) socket.emit('speaking-state', { isSpeaking: false });
        ui.setUserSpeaking(mySocketId, false);
    }

    function leaveRoom() {
        stopPing();
        audio.destroy();
        webrtc.close();
        if (socket) socket.disconnect();

        ui.clearUsers();
        ui.showScreen('login-screen');

        const btn = document.getElementById('join-btn');
        btn.disabled = false;
        btn.querySelector('span').textContent = 'Odaya Katıl';

        // Socket yeniden bağlan
        setTimeout(() => connectSocket(), 500);
    }

    // ===== Bant Genişliği İstatistikleri =====
    function updateStatsPanel(stats) {
        const formatBytes = (bytes) => {
            if (bytes < 1024) return bytes.toFixed(0) + ' B';
            if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
            return (bytes / 1048576).toFixed(2) + ' MB';
        };

        const formatSpeed = (bytesPerSec) => {
            if (bytesPerSec < 1024) return bytesPerSec.toFixed(0) + ' B/s';
            return (bytesPerSec / 1024).toFixed(1) + ' KB/s';
        };

        const formatDuration = (seconds) => {
            const h = Math.floor(seconds / 3600);
            const m = Math.floor((seconds % 3600) / 60);
            const s = Math.floor(seconds % 60);
            if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
            return `${m}:${s.toString().padStart(2, '0')}`;
        };

        document.getElementById('stat-upload').textContent = formatSpeed(stats.uploadSpeed);
        document.getElementById('stat-download').textContent = formatSpeed(stats.downloadSpeed);
        document.getElementById('stat-total').textContent = formatBytes(stats.totalUsage);
        document.getElementById('stat-duration').textContent = formatDuration(stats.sessionDuration);
        document.getElementById('stat-codec').textContent = stats.codec.replace('audio/', '');
        document.getElementById('stat-loss').textContent = stats.packetsLost;
    }

    // ===== Başlat =====
    function init() {
        connectSocket();
        setupEventListeners();
    }

    // DOM hazır olduğunda başlat
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
