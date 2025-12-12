// Replacement game script (drop-in). Assumes same DOM structure/IDs as original HTML.

// ============================================
// GAME CONFIGURATION
// ============================================
const CONFIG = {
    INITIAL_BALANCE: 1.50,
    WHEEL_PRIZES: [
        { text: "1.10 USDT", value: 1.10, color: "#FF6B6B", weight: 5 },
        { text: "0.10 USDT", value: 0.10, color: "#4ECDC4", weight: 35 },
        { text: "TRY AGAIN", value: 0, color: "#6C5CE7", weight: 40 },
        { text: "0.05 USDT", value: 0.05, color: "#FFEAA7", weight: 20 }
    ],
    AD_COOLDOWN: 10000, // 10 seconds
    SPIN_DURATION: 5000 // 5 seconds
};

// ============================================
// GAME STATE
// ============================================
let gameState = {
    balance: 0,
    points: 0,
    spins: 0,
    adsWatched: 0,
    canSpin: true,
    isSpinning: false,
    lastAdTime: 0
};

// rotation state to avoid unbounded transforms
let currentRotation = 0; // degrees

// precomputed segments data (angles)
let wheelSegments = []; // { start: deg, end: deg, prizeIndex }

// ============================================
// DOM ELEMENTS
// ============================================
const elements = {
    balance: document.getElementById('balance'),
    points: document.getElementById('points'),
    spinsCount: document.getElementById('spins-count'),
    adsCount: document.getElementById('ads-count'),
    wheel: document.getElementById('wheel'),
    spinBtn: document.getElementById('spin-btn'),
    adDisplay: document.getElementById('ad-display'),
    rewardPopup: document.getElementById('reward-popup'),
    rewardAmount: document.getElementById('reward-amount'),
    rewardMessage: document.getElementById('reward-message')
};

// ============================================
// INIT
// ============================================
function init() {
    try {
        const tg = window.Telegram && window.Telegram.WebApp;
        if (tg) {
            tg.expand?.();
            tg.ready?.();
            console.log("✅ Telegram Web App initialized");
        } else {
            console.log("ℹ️ Running outside Telegram");
        }
    } catch (e) {
        console.log("ℹ️ Telegram init error", e);
    }

    loadGameState();
    createWheel();
    setupAds();
    updateUI();
}

function loadGameState() {
    try {
        const saved = localStorage.getItem('usdtRewardWheel');
        if (saved) {
            const data = JSON.parse(saved);
            gameState.balance = parseFloat(data.balance) || 0;
            gameState.points = parseInt(data.points) || 0;
            gameState.spins = parseInt(data.spins) || 0;
            gameState.adsWatched = parseInt(data.adsWatched) || 0;
            gameState.lastAdTime = parseInt(data.lastAdTime) || 0;
        } else {
            gameState.balance = CONFIG.INITIAL_BALANCE;
            gameState.points = Math.floor(CONFIG.INITIAL_BALANCE * 100);
        }
    } catch (e) {
        console.error("❌ Error loading game state:", e);
        resetGameState();
    }
}

function saveGameState() {
    try {
        localStorage.setItem('usdtRewardWheel', JSON.stringify(gameState));
    } catch (e) {
        console.error("❌ Error saving game state:", e);
    }
}

function resetGameState() {
    gameState = {
        balance: CONFIG.INITIAL_BALANCE,
        points: Math.floor(CONFIG.INITIAL_BALANCE * 100),
        spins: 0,
        adsWatched: 0,
        canSpin: true,
        isSpinning: false,
        lastAdTime: 0
    };
    currentRotation = 0;
    wheelSegments = [];
    saveGameState();
    updateUI();
}

// ============================================
// WHEEL: build segments and keep angle map
// ============================================
function createWheel() {
    elements.wheel.innerHTML = '';
    wheelSegments = [];

    const totalWeight = CONFIG.WHEEL_PRIZES.reduce((s, p) => s + p.weight, 0);
    let currentAngle = 0;

    // We'll create each segment with the angle proportional to its weight
    CONFIG.WHEEL_PRIZES.forEach((prize, index) => {
        const segmentAngle = (prize.weight / totalWeight) * 360;
        const segment = document.createElement('div');
        segment.className = 'wheel-segment';
        segment.style.backgroundColor = prize.color;

        // Use rotate + skew trick similar to original; keep visual center text rotated half segment angle
        segment.style.transform = `rotate(${currentAngle}deg) skewY(${90 - segmentAngle}deg)`;
        const inner = document.createElement('div');
        inner.style.transform = `rotate(${segmentAngle / 2}deg)`;
        inner.innerText = prize.text;
        segment.appendChild(inner);

        elements.wheel.appendChild(segment);

        // store start and end angles for this prize (angles relative to wheel's 0)
        const start = currentAngle;
        const end = currentAngle + segmentAngle;
        wheelSegments.push({ start, end, prizeIndex: index });

        currentAngle += segmentAngle;
    });

    // CSS transition should not be permanent; remove transition on init
    elements.wheel.style.transition = 'none';
    elements.wheel.style.transform = `rotate(${currentRotation}deg)`;

    console.log("✅ Wheel created with", CONFIG.WHEEL_PRIZES.length, "segments");
}

// ============================================
// Spin: choose prize by weight, then compute target angle in SAME angular map
// ============================================
function choosePrizeByWeight() {
    const totalWeight = CONFIG.WHEEL_PRIZES.reduce((s, p) => s + p.weight, 0);
    let r = Math.random() * totalWeight;
    for (let i = 0; i < CONFIG.WHEEL_PRIZES.length; i++) {
        if (r < CONFIG.WHEEL_PRIZES[i].weight) return { prize: CONFIG.WHEEL_PRIZES[i], index: i };
        r -= CONFIG.WHEEL_PRIZES[i].weight;
    }
    // fallback
    const lastIndex = CONFIG.WHEEL_PRIZES.length - 1;
    return { prize: CONFIG.WHEEL_PRIZES[lastIndex], index: lastIndex };
}

function getRandomAngleInSegment(segment) {
    // pick a random degree within the segment's [start, end)
    const min = segment.start;
    const max = segment.end;
    return min + Math.random() * (max - min);
}

function normalizeAngle(angle) {
    // return angle in [0,360)
    return ((angle % 360) + 360) % 360;
}

function spinWheel() {
    return new Promise((resolve) => {
        console.log("🎡 Spinning wheel...");
        // pick prize by weight
        const { prize, index } = choosePrizeByWeight();
        console.log("🎯 Selected prize:", prize.text);

        // find the corresponding segment entry to compute a target angle
        const segment = wheelSegments.find(s => s.prizeIndex === index);
        if (!segment) {
            console.error("❌ Segment not found for selected prize, defaulting to first");
            resolve(CONFIG.WHEEL_PRIZES[0]);
            return;
        }

        // Choose a random angle inside that segment so the pointer lands inside it visually
        const chosenAngleInWheelCoords = getRandomAngleInSegment(segment); // 0..360 relative to wheel start
        // We want the wheel to stop such that the chosenAngle aligns with pointer at 0deg (top).
        // If the pointer is at 0deg, the wheel rotation should be -chosenAngle (mod 360).
        const desiredFinalRotation = -chosenAngleInWheelCoords;

        // To make the animation satisfy spins, add some full rotations
        const extraRotations = 6; // number of full spins
        // compute new absolute rotation
        const targetRotation = currentRotation + (extraRotations * 360) + desiredFinalRotation - normalizeAngle(currentRotation + desiredFinalRotation) + normalizeAngle(currentRotation + desiredFinalRotation);
        // The logic above keeps rotation arithmetic stable — but simpler:
        // We'll compute a target that ends at currentRotation + extra + (desiredFinalRotation - (currentRotation mod 360))
        const currentRotationMod = normalizeAngle(currentRotation);
        const deltaToDesired = normalizeAngle(desiredFinalRotation - currentRotationMod); // 0..360
        const finalRotation = currentRotation + (extraRotations * 360) + deltaToDesired;

        // animate wheel
        elements.wheel.style.transition = `transform ${CONFIG.SPIN_DURATION}ms cubic-bezier(0.17, 0.67, 0.16, 0.99)`;
        elements.wheel.style.transform = `rotate(${finalRotation}deg)`;

        // Disable pointer events while spinning
        elements.spinBtn.disabled = true;
        elements.wheel.style.pointerEvents = 'none';

        // start confetti near end if winning
        if (prize.value > 0) {
            setTimeout(createConfetti, CONFIG.SPIN_DURATION * 0.8);
        }

        setTimeout(() => {
            // Update state rotation and re-normalize to keep numbers small
            currentRotation = normalizeAngle(finalRotation);
            elements.wheel.style.transition = 'none';
            elements.wheel.style.transform = `rotate(${currentRotation}deg)`;

            // re-enable pointer events
            elements.spinBtn.disabled = false;
            elements.wheel.style.pointerEvents = '';

            console.log("✅ Wheel spin completed, landed on:", prize.text);
            resolve(prize);
        }, CONFIG.SPIN_DURATION + 50);
    });
}

// ============================================
// AD SYSTEM (kept simple & robust)
// ============================================
function setupAds() {
    if (typeof window.show_10312624 !== 'undefined') {
        elements.adDisplay.innerHTML = '✅ Ad system ready!<br><small>Tap button to watch ad & spin</small>';
    } else {
        elements.adDisplay.innerHTML = '🎮 Simulation mode active<br><small>System will simulate ad experience</small>';
        setTimeout(() => {
            if (typeof window.show_10312624 !== 'undefined') {
                elements.adDisplay.innerHTML = '✅ Ad system ready!<br><small>Tap button to watch ad & spin</small>';
            }
        }, 3000);
    }
}

function showAd() {
    return new Promise((resolve) => {
        gameState.canSpin = false;
        updateUI();
        elements.adDisplay.innerHTML = '🎬 Advertisement playing...<br><div class="ad-timer">3s</div>';

        let seconds = 3;
        const timer = setInterval(() => {
            seconds--;
            const el = document.querySelector('.ad-timer');
            if (el) el.textContent = seconds + 's';
            if (seconds <= 0) {
                clearInterval(timer);
                gameState.adsWatched++;
                gameState.lastAdTime = Date.now();
                elements.adDisplay.innerHTML = '✅ Ad completed!<br><small>Spinning wheel...</small>';
                resolve(true);
            }
        }, 1000);

        if (typeof window.show_10312624 !== 'undefined') {
            try {
                window.show_10312624();
            } catch (e) {
                console.error("❌ Error triggering Monetag ad:", e);
            }
        }
    });
}

// ============================================
// GAME FLOW
// ============================================
async function startGame() {
    if (!gameState.canSpin || gameState.isSpinning) return;

    const now = Date.now();
    const timeSinceLastAd = now - gameState.lastAdTime;
    if (timeSinceLastAd < CONFIG.AD_COOLDOWN && gameState.lastAdTime !== 0) {
        const waitSeconds = Math.ceil((CONFIG.AD_COOLDOWN - timeSinceLastAd) / 1000);
        showMessage(`Please wait ${waitSeconds} seconds`);
        return;
    }

    gameState.isSpinning = true;
    gameState.canSpin = false;
    updateUI();

    const adCompleted = await showAd();
    if (!adCompleted) {
        gameState.isSpinning = false;
        gameState.canSpin = true;
        updateUI();
        return;
    }

    elements.spinBtn.innerHTML = '<span>🔄</span><span>SPINNING...</span>';
    const prize = await spinWheel();

    if (prize.value > 0) {
        gameState.balance = parseFloat((gameState.balance + prize.value).toFixed(8));
        gameState.points += Math.floor(prize.value * 100);
        showReward(prize);
    } else {
        showMessage("Better luck next time! 🤞");
    }

    gameState.spins++;
    gameState.isSpinning = false;
    gameState.canSpin = true;

    saveGameState();
    updateUI();
}

// ============================================
// UI Helpers
// ============================================
function updateUI() {
    elements.balance.textContent = gameState.balance.toFixed(2);
    elements.points.textContent = Number(gameState.points).toLocaleString();
    elements.spinsCount.textContent = gameState.spins;
    elements.adsCount.textContent = gameState.adsWatched;

    elements.spinBtn.disabled = !gameState.canSpin || gameState.isSpinning;

    if (gameState.isSpinning) {
        elements.spinBtn.innerHTML = '<span>🔄</span><span>SPINNING...</span>';
    } else if (!gameState.canSpin) {
        elements.spinBtn.innerHTML = '<span>⏳</span><span>PLEASE WAIT...</span>';
    } else {
        elements.spinBtn.innerHTML = '<span>🎯</span><span>WATCH AD & SPIN WHEEL</span>';
    }
}

function showReward(prize) {
    if (prize.value > 0) {
        elements.rewardAmount.textContent = prize.value.toFixed(2);
        elements.rewardMessage.textContent = "USDT added to your balance! 🎉";
    } else {
        elements.rewardAmount.textContent = "TRY AGAIN";
        elements.rewardMessage.textContent = "Better luck next time! 🤞";
    }
    elements.rewardPopup.style.display = 'flex';
    setTimeout(() => {
        if (elements.rewardPopup.style.display === 'flex') closeReward();
    }, 5000);
}
function closeReward() { elements.rewardPopup.style.display = 'none'; }

function showMessage(text) {
    const message = document.createElement('div');
    message.style.cssText = `
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        background: rgba(10, 14, 23, 0.95);
        color: #26a17b;
        padding: 20px 30px;
        border-radius: 15px;
        z-index: 10001;
        font-size: 1.1rem;
        text-align: center;
        border: 2px solid #26a17b;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
        max-width: 80%;
    `;
    message.textContent = text;
    document.body.appendChild(message);
    setTimeout(() => {
        message.style.opacity = '0';
        message.style.transition = 'opacity 0.3s';
        setTimeout(() => message.remove(), 300);
    }, 3000);
}

function createConfetti() {
    const colors = ['#26a17b', '#f0b90b', '#4ECDC4', '#FF6B6B', '#6C5CE7'];
    const count = Math.min(60, Math.max(20, Math.floor(window.innerWidth / 20)));
    for (let i = 0; i < count; i++) {
        const confetti = document.createElement('div');
        confetti.style.cssText = `
            position: fixed;
            width: ${Math.random() * 12 + 6}px;
            height: ${Math.random() * 12 + 6}px;
            background: ${colors[Math.floor(Math.random() * colors.length)]};
            top: -20px;
            left: ${Math.random() * 100}vw;
            border-radius: ${Math.random() > 0.5 ? '50%' : '0'};
            z-index: 9999;
            opacity: 0;
        `;
        document.body.appendChild(confetti);
        const animation = confetti.animate([
            { transform: 'translateY(0) rotate(0deg)', opacity: 1 },
            { transform: `translateY(${window.innerHeight + 100}px) rotate(${Math.random() * 720}deg)`, opacity: 0 }
        ], {
            duration: Math.random() * 2000 + 1500,
            easing: 'cubic-bezier(0.215, 0.610, 0.355, 1)'
        });
        animation.onfinish = () => confetti.remove();
    }
}

// debug/testing helpers (keep if useful)
window.resetGame = function() {
    if (confirm('Reset all game data?')) {
        resetGameState();
        updateUI();
        showMessage('Game reset! 🎮');
    }
};

window.addUSDT = function(amount = 1) {
    gameState.balance += amount;
    gameState.points += Math.floor(amount * 100);
    saveGameState();
    updateUI();
    showMessage(`Added ${amount} USDT! 💰`);
};

// wire up
document.addEventListener('DOMContentLoaded', init);
window.addEventListener('beforeunload', saveGameState);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
        loadGameState();
        updateUI();
    }
});
console.log("📄 Replacement game script loaded");