// ===== ui.js - Arayüz Güncellemeleri =====

class UIManager {
    constructor() {
        this.myId = null;
        this.users = new Map();
    }

    // Ekran değiştir
    showScreen(screenId) {
        document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
        document.getElementById(screenId).classList.add('active');
    }

    // Kullanıcı kartı oluştur
    createUserCard(userId, username, isMe) {
        const card = document.createElement('div');
        card.className = `user-card${isMe ? ' is-me' : ''}`;
        card.id = `user-${userId}`;
        card.innerHTML = `
            <div class="user-avatar">
                <span class="avatar-letter">${username.charAt(0).toUpperCase()}</span>
                <div class="speaking-ring"></div>
            </div>
            <div class="user-name">${this._escapeHtml(username)}</div>
            <div class="user-status ${isMe ? 'active' : ''}">${isMe ? 'Sen' : 'Bağlı'}</div>
            <div class="audio-level-container">
                ${Array(7).fill('<div class="audio-bar" style="height:4px;"></div>').join('')}
            </div>
        `;
        return card;
    }

    // Kullanıcı ekle
    addUser(userId, username, isMe) {
        this.users.set(userId, { username, isMe });
        if (isMe) this.myId = userId;

        const grid = document.getElementById('users-grid');
        const card = this.createUserCard(userId, username, isMe);
        grid.appendChild(card);

        this.updateWaitingMessage();
    }

    // Kullanıcı kaldır
    removeUser(userId) {
        this.users.delete(userId);
        const card = document.getElementById(`user-${userId}`);
        if (card) {
            card.style.animation = 'cardSlideIn 0.3s ease reverse';
            setTimeout(() => card.remove(), 300);
        }
        this.updateWaitingMessage();
    }

    // Tüm kullanıcıları temizle
    clearUsers() {
        this.users.clear();
        document.getElementById('users-grid').innerHTML = '';
        this.updateWaitingMessage();
    }

    // Bekleme mesajını güncelle
    updateWaitingMessage() {
        const waiting = document.getElementById('waiting-message');
        const userCount = this.users.size;

        if (userCount < 2) {
            waiting.style.display = 'block';
        } else {
            waiting.style.display = 'none';
        }
    }

    // Konuşma durumu güncelle
    setUserSpeaking(userId, isSpeaking) {
        const card = document.getElementById(`user-${userId}`);
        if (card) {
            if (isSpeaking) {
                card.classList.add('speaking');
            } else {
                card.classList.remove('speaking');
            }
        }
    }

    // Ses seviyesi barlarını güncelle
    updateAudioLevel(userId, level) {
        const card = document.getElementById(`user-${userId}`);
        if (!card) return;

        const bars = card.querySelectorAll('.audio-bar');
        const barCount = bars.length;

        bars.forEach((bar, i) => {
            const barLevel = Math.max(0, level - (i * 0.08));
            const height = 4 + (barLevel * 28);
            bar.style.height = `${height}px`;
        });
    }

    // Bağlantı durumunu güncelle
    updateConnectionStatus(status) {
        const el = document.getElementById('connection-status');
        el.className = 'conn-status';

        switch (status) {
            case 'connected':
                el.textContent = 'Bağlı';
                el.classList.add('connected');
                break;
            case 'connecting':
            case 'new':
                el.textContent = 'Bağlanıyor...';
                el.classList.add('connecting');
                break;
            case 'disconnected':
            case 'failed':
            case 'closed':
                el.textContent = 'Bağlantı Kesildi';
                el.classList.add('disconnected');
                break;
            default:
                el.textContent = status;
                el.classList.add('connecting');
        }
    }

    // Mikrofon buton durumu
    updateMicButton(enabled) {
        const btn = document.getElementById('mic-toggle');
        const onIcon = btn.querySelector('.mic-on-icon');
        const offIcon = btn.querySelector('.mic-off-icon');

        if (enabled) {
            btn.classList.remove('muted');
            onIcon.style.display = '';
            offIcon.style.display = 'none';
        } else {
            btn.classList.add('muted');
            onIcon.style.display = 'none';
            offIcon.style.display = '';
        }
    }

    // Hoparlör buton durumu
    updateSpeakerButton(enabled) {
        const btn = document.getElementById('speaker-toggle');
        const onIcon = btn.querySelector('.speaker-on-icon');
        const offIcon = btn.querySelector('.speaker-off-icon');

        if (enabled) {
            btn.classList.remove('muted');
            onIcon.style.display = '';
            offIcon.style.display = 'none';
        } else {
            btn.classList.add('muted');
            onIcon.style.display = 'none';
            offIcon.style.display = '';
        }
    }

    // PTT buton durumu
    updatePTTButton(active) {
        const btn = document.getElementById('ptt-btn');
        if (active) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    }

    // PTT görünürlük (sürekli modda gizle)
    setPTTVisible(visible) {
        const btn = document.getElementById('ptt-btn');
        if (visible) {
            btn.classList.remove('hidden-ptt');
        } else {
            btn.classList.add('hidden-ptt');
        }
    }

    // Toast bildirim göster
    showToast(message, icon = '🔔', duration = 3000) {
        const container = document.getElementById('toast-container');
        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.innerHTML = `<span class="toast-icon">${icon}</span><span>${this._escapeHtml(message)}</span>`;
        container.appendChild(toast);

        setTimeout(() => {
            toast.classList.add('toast-out');
            setTimeout(() => toast.remove(), 300);
        }, duration);
    }

    // Login sunucu durumu
    updateServerStatus(online) {
        const dot = document.querySelector('.login-footer .status-dot');
        const text = document.querySelector('.login-footer span');

        if (online) {
            dot.className = 'status-dot online';
            text.textContent = 'Sunucu bağlantısı aktif';
        } else {
            dot.className = 'status-dot offline';
            text.textContent = 'Sunucu bağlantısı yok';
        }
    }

    // Login hata mesajı
    showLoginError(message) {
        const el = document.getElementById('login-error');
        el.textContent = message;
        el.style.display = 'block';
    }

    hideLoginError() {
        document.getElementById('login-error').style.display = 'none';
    }

    // Ping göster
    updatePing(ms) {
        document.querySelector('.ping-value').textContent = ms;
    }

    // XSS koruması
    _escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
}

// Global instance
window.uiManager = new UIManager();
