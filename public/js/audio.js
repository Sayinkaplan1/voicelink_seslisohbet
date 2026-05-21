// ===== audio.js - Ses Kontrolleri ve Analiz =====

class AudioManager {
    constructor() {
        this.localStream = null;
        this.processedStream = null; // GainNode'dan geçen stream
        this.audioContext = null;
        this.analyser = null;
        this.gainNode = null; // Mikrofon seviyesi kontrolü
        this.micEnabled = true;
        this.speakerEnabled = true;
        this.pttMode = true; // Push-to-talk varsayılan
        this.isSpeaking = false;
        this.volumeLevel = 1.0;
        this.micGainLevel = 1.0;
        this.levelCallback = null;
        this.animFrameId = null;
        this._levelIntervalId = null; // Arka plan için setInterval tabanlı monitor
        this._wakeLock = null; // Screen Wake Lock
        this._bgKeepAliveInterval = null; // Background keep-alive
    }

    // Mikrofon erişimi al
    async init() {
        try {
            this.localStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: false, // Manuel gain kontrolü için kapat
                    sampleRate: 48000
                }
            });

            // AudioContext ile ses işleme zinciri
            this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
            const source = this.audioContext.createMediaStreamSource(this.localStream);

            // GainNode - mikrofon seviyesi kontrolü
            this.gainNode = this.audioContext.createGain();
            this.gainNode.gain.value = this.micGainLevel;

            // Analyser - ses seviyesi göstergesi
            this.analyser = this.audioContext.createAnalyser();
            this.analyser.fftSize = 256;
            this.analyser.smoothingTimeConstant = 0.8;

            // İşlenmiş ses çıkışı (WebRTC'ye gönderilecek)
            const destination = this.audioContext.createMediaStreamDestination();

            // Zincir: Mikrofon → GainNode → Analyser → Destination
            source.connect(this.gainNode);
            this.gainNode.connect(this.analyser);
            this.gainNode.connect(destination);

            // İşlenmiş stream'i sakla (WebRTC bunu kullanacak)
            this.processedStream = destination.stream;

            // PTT modunda başlat - mikrofon kapalı
            if (this.pttMode) {
                this.setTrackEnabled(false);
            }

            // Arka plan korumasını başlat
            this._setupBackgroundProtection();

            return this.processedStream;
        } catch (err) {
            console.error('Mikrofon erişim hatası:', err);
            throw new Error('Mikrofon erişimi reddedildi. Lütfen tarayıcı izinlerini kontrol edin.');
        }
    }

    // ===== ARKA PLAN KORUMASI =====
    _setupBackgroundProtection() {
        // 1. Web Lock API - Tarayıcının sekmeyi uyutmasını engeller
        this._acquireWebLock();

        // 2. Visibility change - Sekme arka plana atıldığında AudioContext'i koru
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                console.log('[Audio] Sekme arka plana alındı - koruma aktif');
                this._onBackgrounded();
            } else {
                console.log('[Audio] Sekme ön plana geldi');
                this._onForegrounded();
            }
        });

        // 3. Wake Lock API - Ekranın kapanmasını engelle (mobil için)
        this._acquireWakeLock();
    }

    // Web Lock API - Sekmenin throttle edilmesini engeller
    _acquireWebLock() {
        if ('locks' in navigator) {
            navigator.locks.request('voicelink-audio-lock', { mode: 'shared' }, () => {
                // Bu lock serbest bırakılana kadar tarayıcı sekmeyi kısıtlamaz
                return new Promise(() => {
                    // Sayfa kapanana kadar resolve etme - lock aktif kalsın
                    console.log('[Audio] Web Lock edinildi - arka plan koruması aktif');
                });
            }).catch(() => {
                console.warn('[Audio] Web Lock edinilemedi');
            });
        }
    }

    // Wake Lock API - Ekranın kapanmasını engelle
    async _acquireWakeLock() {
        if ('wakeLock' in navigator) {
            try {
                this._wakeLock = await navigator.wakeLock.request('screen');
                console.log('[Audio] Wake Lock aktif');

                // Visibility change'de yeniden edin
                this._wakeLock.addEventListener('release', () => {
                    console.log('[Audio] Wake Lock serbest bırakıldı');
                });
            } catch (err) {
                console.warn('[Audio] Wake Lock edinilemedi:', err.message);
            }
        }
    }

    // Sekme arka plana alındığında
    _onBackgrounded() {
        // AudioContext'i resume et (tarayıcı suspend edebilir)
        if (this.audioContext && this.audioContext.state === 'suspended') {
            this.audioContext.resume().catch(() => {});
        }

        // requestAnimationFrame arka planda çalışmaz, setInterval'e geç
        if (this.animFrameId) {
            cancelAnimationFrame(this.animFrameId);
            this.animFrameId = null;
        }
        // setInterval ile devam et (arka planda da çalışır, 1 saniye aralıkla)
        if (!this._levelIntervalId && this.analyser) {
            this._levelIntervalId = setInterval(() => {
                this._collectLevel();
            }, 500);
        }

        // Periyodik AudioContext resume (tarayıcı tekrar suspend edebilir)
        if (!this._bgKeepAliveInterval) {
            this._bgKeepAliveInterval = setInterval(() => {
                if (this.audioContext && this.audioContext.state === 'suspended') {
                    this.audioContext.resume().catch(() => {});
                }
            }, 3000);
        }
    }

    // Sekme ön plana geldiğinde
    _onForegrounded() {
        // AudioContext'i resume et
        if (this.audioContext && this.audioContext.state === 'suspended') {
            this.audioContext.resume().catch(() => {});
        }

        // setInterval'i durdur, requestAnimationFrame'e geri dön
        if (this._levelIntervalId) {
            clearInterval(this._levelIntervalId);
            this._levelIntervalId = null;
        }
        if (this._bgKeepAliveInterval) {
            clearInterval(this._bgKeepAliveInterval);
            this._bgKeepAliveInterval = null;
        }

        // requestAnimationFrame ile devam et
        if (!this.animFrameId && this.analyser) {
            this._monitorLevel();
        }

        // Wake Lock yeniden edin
        this._acquireWakeLock();
    }

    // Ses seviyesi toplama (hem rAF hem setInterval tarafından çağrılır)
    _collectLevel() {
        if (!this.analyser) return;

        const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
        this.analyser.getByteFrequencyData(dataArray);

        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i];
        }
        const average = sum / dataArray.length;
        const level = Math.min(average / 128, 1);

        if (this.levelCallback) {
            this.levelCallback(level);
        }

        return level;
    }

    // Track'i aç/kapat
    setTrackEnabled(enabled) {
        if (this.processedStream) {
            this.processedStream.getAudioTracks().forEach(track => {
                track.enabled = enabled && this.micEnabled;
            });
        }
    }

    // Mikrofon gain seviyesi ayarla (0-200 arası, 100 = normal)
    setMicGain(value) {
        this.micGainLevel = value / 100;
        if (this.gainNode) {
            this.gainNode.gain.setValueAtTime(this.micGainLevel, this.audioContext.currentTime);
        }
    }

    // Push-to-talk: basılı tutunca aç
    startTalking() {
        if (!this.pttMode || !this.micEnabled) return;
        this.isSpeaking = true;
        this.setTrackEnabled(true);
    }

    // Push-to-talk: bırakınca kapat
    stopTalking() {
        if (!this.pttMode) return;
        this.isSpeaking = false;
        this.setTrackEnabled(false);
    }

    // Mikrofon toggle
    toggleMic() {
        this.micEnabled = !this.micEnabled;
        if (!this.pttMode) {
            this.setTrackEnabled(this.micEnabled);
        } else if (!this.micEnabled) {
            this.setTrackEnabled(false);
        }
        return this.micEnabled;
    }

    // Sürekli mod toggle
    setAlwaysOn(enabled) {
        this.pttMode = !enabled;
        if (enabled) {
            this.setTrackEnabled(this.micEnabled);
            this.isSpeaking = this.micEnabled;
        } else {
            this.isSpeaking = false;
            this.setTrackEnabled(false);
        }
    }

    // Hoparlör toggle
    toggleSpeaker() {
        this.speakerEnabled = !this.speakerEnabled;
        const remoteAudio = document.getElementById('remote-audio');
        if (remoteAudio) {
            remoteAudio.muted = !this.speakerEnabled;
        }
        return this.speakerEnabled;
    }

    // Ses seviyesi ayarla
    setVolume(value) {
        this.volumeLevel = value / 100;
        const remoteAudio = document.getElementById('remote-audio');
        if (remoteAudio) {
            remoteAudio.volume = this.volumeLevel;
        }
    }

    // Ses seviyesi analizi başlat
    startLevelMonitor(callback) {
        this.levelCallback = callback;
        this._monitorLevel();
    }

    _monitorLevel() {
        if (!this.analyser) return;
        this._collectLevel();
        this.animFrameId = requestAnimationFrame(() => this._monitorLevel());
    }

    // Temizle
    destroy() {
        if (this.animFrameId) cancelAnimationFrame(this.animFrameId);
        if (this._levelIntervalId) clearInterval(this._levelIntervalId);
        if (this._bgKeepAliveInterval) clearInterval(this._bgKeepAliveInterval);
        if (this._wakeLock) {
            this._wakeLock.release().catch(() => {});
            this._wakeLock = null;
        }
        if (this.localStream) {
            this.localStream.getTracks().forEach(track => track.stop());
        }
        if (this.processedStream) {
            this.processedStream.getTracks().forEach(track => track.stop());
        }
        if (this.audioContext) {
            this.audioContext.close();
        }
    }

    // Bildirim sesi çal (Web Audio API ile üretilir)
    playNotification(type) {
        try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);

            if (type === 'connect') {
                osc.frequency.setValueAtTime(523, ctx.currentTime);
                osc.frequency.setValueAtTime(659, ctx.currentTime + 0.1);
                osc.frequency.setValueAtTime(784, ctx.currentTime + 0.2);
                gain.gain.setValueAtTime(0.15, ctx.currentTime);
                gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
                osc.start(ctx.currentTime);
                osc.stop(ctx.currentTime + 0.4);
            } else if (type === 'disconnect') {
                osc.frequency.setValueAtTime(784, ctx.currentTime);
                osc.frequency.setValueAtTime(523, ctx.currentTime + 0.15);
                gain.gain.setValueAtTime(0.15, ctx.currentTime);
                gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
                osc.start(ctx.currentTime);
                osc.stop(ctx.currentTime + 0.3);
            }

            setTimeout(() => ctx.close(), 1000);
        } catch (e) {}
    }
}

// Global instance
window.audioManager = new AudioManager();
