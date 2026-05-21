// ===== webrtc.js - WebRTC Bağlantı Yönetimi =====

class WebRTCManager {
    constructor() {
        this.peerConnection = null;
        this.remoteStream = null;
        this.socket = null;
        this.remoteUserId = null;
        this.isInitiator = false;
        this.onConnectionStateChange = null;
        this.onStatsUpdate = null; // Bant genişliği callback
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 5;
        this.statsInterval = null;
        this.lastBytesReceived = 0;
        this.lastBytesSent = 0;
        this.lastStatsTime = 0;
        this.totalBytesReceived = 0;
        this.totalBytesSent = 0;
        this.sessionStartTime = 0;

        // Bitrate ayarı (bps) - varsayılan 24kbps
        this.maxBitrate = 24000;

        // Opus optimizasyon profilleri
        this.qualityProfiles = {
            'ekonomik': { bitrate: 12, dtx: true, fec: false, cbr: false, maxptime: 120, stereo: false, spropStereo: false, bandwidth: 'narrowband' },
            'dusuk':    { bitrate: 16, dtx: true, fec: false, cbr: false, maxptime: 60,  stereo: false, spropStereo: false, bandwidth: 'narrowband' },
            'normal':   { bitrate: 24, dtx: true, fec: true,  cbr: false, maxptime: 40,  stereo: false, spropStereo: false, bandwidth: 'mediumband' },
            'yuksek':   { bitrate: 32, dtx: false, fec: true,  cbr: false, maxptime: 20,  stereo: false, spropStereo: false, bandwidth: 'fullband' },
            'ultra':    { bitrate: 64, dtx: false, fec: true,  cbr: false, maxptime: 20,  stereo: false, spropStereo: false, bandwidth: 'fullband' }
        };

        this.currentProfile = 'normal';

        // ICE sunucuları (Google ücretsiz STUN)
        this.config = {
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'stun:stun1.l.google.com:19302' },
                { urls: 'stun:stun2.l.google.com:19302' }
            ]
        };
    }

    init(socket) {
        this.socket = socket;
        this._setupSocketListeners();
    }

    _setupSocketListeners() {
        this.socket.on('webrtc-offer', async ({ offer, senderId }) => {
            console.log('[WebRTC] Offer alındı:', senderId);
            this.remoteUserId = senderId;
            await this._handleOffer(offer, senderId);
        });

        this.socket.on('webrtc-answer', async ({ answer, senderId }) => {
            console.log('[WebRTC] Answer alındı:', senderId);
            if (this.peerConnection) {
                await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
                await this._applyBitrateLimit();
            }
        });

        this.socket.on('webrtc-ice-candidate', async ({ candidate, senderId }) => {
            if (this.peerConnection && candidate) {
                try {
                    await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
                } catch (err) {
                    console.warn('[WebRTC] ICE candidate eklenemedi:', err);
                }
            }
        });
    }

    // ===== OPUS SDP OPTİMİZASYONU =====
    // SDP'de Opus codec parametrelerini düzenle
    _optimizeSDP(sdp) {
        const profile = this.qualityProfiles[this.currentProfile];
        if (!profile) return sdp;

        // Opus fmtp satırını bul ve parametreleri ekle/değiştir
        const lines = sdp.split('\r\n');
        const newLines = [];

        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];

            // Opus codec'in fmtp satırını bul
            if (line.startsWith('a=fmtp:') && this._isOpusPayload(lines, line)) {
                // Mevcut parametreleri parse et
                const colonIdx = line.indexOf(' ');
                const prefix = line.substring(0, colonIdx + 1);
                const existingParams = line.substring(colonIdx + 1);
                const params = new Map();

                // Mevcut parametreleri oku
                existingParams.split(';').forEach(p => {
                    const [key, value] = p.trim().split('=');
                    if (key) params.set(key.trim(), value ? value.trim() : '');
                });

                // Optimizasyon parametrelerini uygula
                params.set('maxaveragebitrate', String(profile.bitrate * 1000));
                params.set('maxplaybackrate', this._getBandwidthRate(profile.bandwidth));
                params.set('usedtx', profile.dtx ? '1' : '0');
                params.set('useinbandfec', profile.fec ? '1' : '0');
                params.set('cbr', profile.cbr ? '1' : '0');
                params.set('stereo', profile.stereo ? '1' : '0');
                params.set('sprop-stereo', profile.spropStereo ? '1' : '0');
                params.set('maxptime', String(profile.maxptime));
                params.set('ptime', '20');

                // Parametreleri birleştir
                const paramStr = Array.from(params.entries())
                    .map(([k, v]) => `${k}=${v}`)
                    .join(';');
                line = prefix + paramStr;

                console.log(`[Opus] Profil: ${this.currentProfile} | Parametreler: ${paramStr}`);
            }

            // b=AS satırını bant genişliği sınırı olarak ayarla
            if (line.startsWith('m=audio')) {
                newLines.push(line);
                // Bir sonraki c= satırından sonra bant genişliği ekle
                continue;
            }

            newLines.push(line);
        }

        return newLines.join('\r\n');
    }

    // Opus payload type'ını kontrol et
    _isOpusPayload(allLines, fmtpLine) {
        const payloadType = fmtpLine.match(/a=fmtp:(\d+)/);
        if (!payloadType) return false;
        const pt = payloadType[1];
        // opus rtpmap satırını ara
        return allLines.some(l => l.includes(`a=rtpmap:${pt}`) && l.toLowerCase().includes('opus'));
    }

    // Bant genişliğine göre playback rate
    _getBandwidthRate(bandwidth) {
        switch (bandwidth) {
            case 'narrowband': return '8000';    // 4kHz - telefon kalitesi
            case 'mediumband': return '12000';   // 6kHz - iyi konuşma kalitesi
            case 'wideband': return '16000';     // 8kHz - HD ses
            case 'fullband': return '48000';     // 24kHz - tam kalite
            default: return '12000';
        }
    }

    // Bitrate sınırlama uygula (RTCRtpSender üzerinden)
    async _applyBitrateLimit() {
        if (!this.peerConnection) return;

        const senders = this.peerConnection.getSenders();
        for (const sender of senders) {
            if (sender.track && sender.track.kind === 'audio') {
                try {
                    const params = sender.getParameters();
                    if (!params.encodings || params.encodings.length === 0) {
                        params.encodings = [{}];
                    }
                    params.encodings[0].maxBitrate = this.maxBitrate;
                    await sender.setParameters(params);
                    console.log(`[WebRTC] Bitrate sınırı: ${this.maxBitrate / 1000}kbps`);
                } catch (err) {
                    console.warn('[WebRTC] Bitrate sınırlama hatası:', err);
                }
            }
        }
    }

    // Kalite profili ayarla
    async setQualityProfile(profileName) {
        if (!this.qualityProfiles[profileName]) return;
        this.currentProfile = profileName;
        const profile = this.qualityProfiles[profileName];
        this.maxBitrate = profile.bitrate * 1000;
        await this._applyBitrateLimit();
        console.log(`[WebRTC] Kalite profili: ${profileName} (${profile.bitrate}kbps, DTX:${profile.dtx}, FEC:${profile.fec})`);
    }

    // Bitrate ayarla (kbps cinsinden) - geriye uyumluluk
    async setBitrate(kbps) {
        // En yakın profili seç
        if (kbps <= 12) await this.setQualityProfile('ekonomik');
        else if (kbps <= 16) await this.setQualityProfile('dusuk');
        else if (kbps <= 24) await this.setQualityProfile('normal');
        else if (kbps <= 32) await this.setQualityProfile('yuksek');
        else await this.setQualityProfile('ultra');
    }

    // Peer bağlantısı oluştur
    _createPeerConnection() {
        if (this.peerConnection) {
            this.peerConnection.close();
        }

        this.peerConnection = new RTCPeerConnection(this.config);

        // İşlenmiş ses stream'ini kullan (GainNode'dan geçen)
        const stream = window.audioManager.processedStream;
        if (stream) {
            stream.getTracks().forEach(track => {
                this.peerConnection.addTrack(track, stream);
            });
        }

        // Uzak ses stream'i al
        this.peerConnection.ontrack = (event) => {
            console.log('[WebRTC] Uzak ses alındı');
            this.remoteStream = event.streams[0];
            const remoteAudio = document.getElementById('remote-audio');
            if (remoteAudio) {
                remoteAudio.srcObject = this.remoteStream;
                remoteAudio.volume = window.audioManager.volumeLevel;
            }
        };

        // ICE candidate gönder
        this.peerConnection.onicecandidate = (event) => {
            if (event.candidate && this.remoteUserId) {
                this.socket.emit('webrtc-ice-candidate', {
                    candidate: event.candidate,
                    targetId: this.remoteUserId
                });
            }
        };

        // Bağlantı durumu değişikliği
        this.peerConnection.onconnectionstatechange = () => {
            const state = this.peerConnection.connectionState;
            console.log('[WebRTC] Bağlantı durumu:', state);

            if (this.onConnectionStateChange) {
                this.onConnectionStateChange(state);
            }

            if (state === 'connected') {
                this.reconnectAttempts = 0;
                this.sessionStartTime = Date.now();
                this._startStatsMonitor();
                this._applyBitrateLimit();
            } else if (state === 'failed' || state === 'disconnected') {
                this._stopStatsMonitor();
                this._handleDisconnection();
            }
        };

        this.peerConnection.oniceconnectionstatechange = () => {
            console.log('[WebRTC] ICE durumu:', this.peerConnection.iceConnectionState);
        };

        return this.peerConnection;
    }

    // Bant genişliği istatistikleri izle
    _startStatsMonitor() {
        this.lastStatsTime = Date.now();
        this.lastBytesReceived = 0;
        this.lastBytesSent = 0;
        this.totalBytesReceived = 0;
        this.totalBytesSent = 0;

        this.statsInterval = setInterval(() => this._collectStats(), 2000);
    }

    _stopStatsMonitor() {
        if (this.statsInterval) {
            clearInterval(this.statsInterval);
            this.statsInterval = null;
        }
    }

    async _collectStats() {
        if (!this.peerConnection) return;

        try {
            const stats = await this.peerConnection.getStats();
            const now = Date.now();
            const elapsed = (now - this.lastStatsTime) / 1000;
            let currentBytesReceived = 0;
            let currentBytesSent = 0;
            let codec = '';
            let packetsLost = 0;
            let jitter = 0;

            stats.forEach(report => {
                if (report.type === 'inbound-rtp' && report.kind === 'audio') {
                    currentBytesReceived = report.bytesReceived || 0;
                    packetsLost = report.packetsLost || 0;
                    jitter = report.jitter || 0;
                }
                if (report.type === 'outbound-rtp' && report.kind === 'audio') {
                    currentBytesSent = report.bytesSent || 0;
                }
                if (report.type === 'codec' && report.mimeType) {
                    codec = report.mimeType;
                }
            });

            const downloadSpeed = this.lastBytesReceived > 0
                ? (currentBytesReceived - this.lastBytesReceived) / elapsed
                : 0;
            const uploadSpeed = this.lastBytesSent > 0
                ? (currentBytesSent - this.lastBytesSent) / elapsed
                : 0;

            this.totalBytesReceived = currentBytesReceived;
            this.totalBytesSent = currentBytesSent;
            this.lastBytesReceived = currentBytesReceived;
            this.lastBytesSent = currentBytesSent;
            this.lastStatsTime = now;

            if (this.onStatsUpdate) {
                const sessionDuration = (now - this.sessionStartTime) / 1000;
                const profile = this.qualityProfiles[this.currentProfile];
                this.onStatsUpdate({
                    downloadSpeed: Math.max(0, downloadSpeed),
                    uploadSpeed: Math.max(0, uploadSpeed),
                    totalDownloaded: this.totalBytesReceived,
                    totalUploaded: this.totalBytesSent,
                    totalUsage: this.totalBytesReceived + this.totalBytesSent,
                    codec: codec || 'opus',
                    packetsLost,
                    jitter: (jitter * 1000).toFixed(1),
                    sessionDuration,
                    bitrateKbps: this.maxBitrate / 1000,
                    profile: this.currentProfile,
                    dtx: profile ? profile.dtx : false,
                    fec: profile ? profile.fec : false
                });
            }
        } catch (err) {
            console.warn('[WebRTC] Stats toplama hatası:', err);
        }
    }

    // Çağrı başlat (offer oluştur)
    async startCall(remoteUserId) {
        this.remoteUserId = remoteUserId;
        this.isInitiator = true;

        this._createPeerConnection();

        try {
            let offer = await this.peerConnection.createOffer({
                offerToReceiveAudio: true
            });

            // Opus SDP optimizasyonu uygula
            const optimizedSDP = this._optimizeSDP(offer.sdp);
            offer = new RTCSessionDescription({ type: offer.type, sdp: optimizedSDP });

            await this.peerConnection.setLocalDescription(offer);

            this.socket.emit('webrtc-offer', {
                offer: offer,
                targetId: remoteUserId
            });

            console.log('[WebRTC] Optimized offer gönderildi:', remoteUserId);
        } catch (err) {
            console.error('[WebRTC] Offer oluşturma hatası:', err);
        }
    }

    // Gelen offer'a cevap ver
    async _handleOffer(offer, senderId) {
        this.isInitiator = false;
        this._createPeerConnection();

        try {
            await this.peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
            let answer = await this.peerConnection.createAnswer();

            // Opus SDP optimizasyonu uygula
            const optimizedSDP = this._optimizeSDP(answer.sdp);
            answer = new RTCSessionDescription({ type: answer.type, sdp: optimizedSDP });

            await this.peerConnection.setLocalDescription(answer);

            this.socket.emit('webrtc-answer', {
                answer: answer,
                targetId: senderId
            });

            console.log('[WebRTC] Optimized answer gönderildi:', senderId);

            await this._applyBitrateLimit();
        } catch (err) {
            console.error('[WebRTC] Answer oluşturma hatası:', err);
        }
    }

    // Bağlantı koptuğunda yeniden dene
    _handleDisconnection() {
        if (this.reconnectAttempts < this.maxReconnectAttempts && this.remoteUserId) {
            this.reconnectAttempts++;
            console.log(`[WebRTC] Yeniden bağlanma denemesi ${this.reconnectAttempts}/${this.maxReconnectAttempts}`);

            setTimeout(() => {
                if (this.isInitiator) {
                    this.startCall(this.remoteUserId);
                }
            }, 2000 * this.reconnectAttempts);
        }
    }

    // Bağlantıyı kapat
    close() {
        this._stopStatsMonitor();
        if (this.peerConnection) {
            this.peerConnection.close();
            this.peerConnection = null;
        }
        this.remoteStream = null;
        this.remoteUserId = null;
        this.reconnectAttempts = 0;
    }

    getState() {
        return this.peerConnection ? this.peerConnection.connectionState : 'closed';
    }
}

// Global instance
window.webrtcManager = new WebRTCManager();
