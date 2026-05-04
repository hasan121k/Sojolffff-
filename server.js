const express = require('express');
const axios = require('axios');
const { initializeApp } = require('firebase/app');
const { getDatabase, ref, onValue } = require('firebase/database');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

process.on('unhandledRejection', () => {});
process.on('uncaughtException', () => {});

// ==========================================
// 💥 FIREBASE CONFIGURATION (Admin Panel)
// ==========================================
const firebaseConfig = {
    apiKey: "AIzaSyAN2zZ2FA6W4wbhjtOCmyRv5l4inz1sFk0",
    authDomain: "sojol-1dfa8.firebaseapp.com",
    databaseURL: "https://sojol-1dfa8-default-rtdb.firebaseio.com",
    projectId: "sojol-1dfa8",
    storageBucket: "sojol-1dfa8.firebasestorage.app",
    messagingSenderId: "296771261813",
    appId: "1:296771261813:web:0a1cd46ad673d3b7b6ef3c"
};

const firebaseApp = initializeApp(firebaseConfig);
const db = getDatabase(firebaseApp);
const dbRef = ref(db, 'botConfig');

let config = {
    botToken: "", channelId: "", msg_signal: "", msg_win: "", msg_loss: "",
    msg_winloss_enabled: true, sequence_mode: "msg_first", stickers_enabled: true,
    servers: { '30S': false, '1M': false, '3M': false, '5M': false }, // Default Off
    stickers: { bigWin: [], smallWin: [], loss: [], numStickers: [] }
};

// ফায়ারবেস থেকে লাইভ ডাটা সিঙ্ক
onValue(dbRef, (snapshot) => {
    const data = snapshot.val();
    if(data) {
        config = data;
        if(!config.servers) config.servers = { '30S': false, '1M': false, '3M': false, '5M': false };
        console.log("✅ Firebase Admin Panel Synced Successfully!");
    }
});
// ==========================================

const APIS = {
    '30S': 'https://draw.ar-lottery01.com/WinGo/WinGo_30S/GetHistoryIssuePage.json',
    '1M':  'https://draw.ar-lottery01.com/WinGo/WinGo_1M/GetHistoryIssuePage.json',
    '3M':  'https://draw.ar-lottery01.com/WinGo/WinGo_3M/GetHistoryIssuePage.json',
    '5M':  'https://draw.ar-lottery01.com/WinGo/WinGo_5M/GetHistoryIssuePage.json'
};

const state = {
    '30S': { p: null, nextPStr: null, pred: null, predNum: [], history: [] },
    '1M':  { p: null, nextPStr: null, pred: null, predNum: [], history: [] },
    '3M':  { p: null, nextPStr: null, pred: null, predNum: [], history: [] },
    '5M':  { p: null, nextPStr: null, pred: null, predNum: [], history: [] }
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

function toFancySize(size) { return size === "BIG" ? "𝘽𝙄𝙂" : "𝙎𝙈𝘼𝙇𝙇"; }
function toFancyNum(numStr) {
    const chars = ["𝟬","𝟭","𝟮","𝟯","𝟰","𝟱","𝟲","𝟳","𝟴","𝟵"];
    return String(numStr).split('').map(d => chars[parseInt(d)] || d).join('');
}

function calculatePrediction(list) {
    const last5 = list.slice(0, 5).map(x => parseInt(x.number) >= 5 ? "BIG" : "SMALL");
    let predSize = (last5[0] === "BIG") ? "SMALL" : "BIG";
    if (last5[0] === last5[1] && last5[1] === last5[2]) predSize = last5[0]; 

    const lastPeriod = parseInt(list[0].issueNumber.slice(-1)) || 0;
    let numArr = (predSize === "BIG") ? [5,6,7,8,9] : [0,1,2,3,4];
    let n1 = numArr[lastPeriod % 5];
    let n2 = numArr[(lastPeriod + 2) % 5];
    
    return { size: predSize, nums: [n1, n2] };
}

// Telegram Message & Sticker Senders
async function sendMsgToTelegram(text) {
    if(!config.botToken || !config.channelId || !text) return;
    try { await axios.post(`https://api.telegram.org/bot${config.botToken}/sendMessage`, { chat_id: config.channelId, text: text, parse_mode: 'HTML' }); } catch (e) {}
}
async function sendStickerToTelegram(stickerId) {
    if(!config.botToken || !config.channelId || !stickerId || stickerId.trim() === "") return;
    try { await axios.post(`https://api.telegram.org/bot${config.botToken}/sendSticker`, { chat_id: config.channelId, sticker: stickerId.trim() }); } catch (e) {}
}

// 💥 অ্যাডভান্সড মাল্টি-প্রক্সি: Render IP ব্লক করলেও এটি ডাটা নিয়ে আসবে
async function fetchLotteryData(url) {
    const timestamp = Date.now();
    const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36' };
    const targetUrl = `${url}?t=${timestamp}`;

    // 1. Direct Fetch
    try {
        const res1 = await axios.get(targetUrl, { headers, timeout: 4000 });
        if (res1.data && res1.data.data && res1.data.data.list) return res1.data;
    } catch (e) {}

    // 2. Codetabs Proxy Bypass
    try {
        const res2 = await axios.get(`https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`, { timeout: 5000 });
        if (res2.data && res2.data.data && res2.data.data.list) return res2.data;
    } catch (e) {}

    // 3. AllOrigins Proxy Bypass
    try {
        const res3 = await axios.get(`https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`, { timeout: 5000 });
        if (res3.data && res3.data.data && res3.data.data.list) return res3.data;
    } catch (e) {}

    return null;
}

// 💥 অ্যাডমিন প্যানেল কন্ট্রোল (এখানেই সিদ্ধান্ত হবে মেসেজ যাবে কি না)
async function handleTelegramSequence(server, oldPeriod, oldPred, isWin, isNumWin, winningNum, nextPeriodStr, nextPred, nextNumArr) {
    
    // 🛑 যদি ফায়ারবেস অ্যাডমিন প্যানেলে এই সার্ভারটি OFF থাকে, তবে এখানেই ব্লক করে দিবে! কোনো মেসেজ যাবে না।
    if (!config.servers || config.servers[server] !== true) {
        console.log(`[BLOCKED] Telegram forwarding for ${server} is turned OFF in Admin Panel.`);
        return; 
    }

    let shortOldPeriod = oldPeriod.slice(-5);
    let shortNextPeriod = nextPeriodStr.slice(-5);
    let fancyNextPred = toFancySize(nextPred);
    let fancyNextNumText = toFancyNum(nextNumArr[0]) + "-" + toFancyNum(nextNumArr[1]);

    let resultText = isWin ? (config.msg_win || "✅ PERIOD {period} WIN!") : (config.msg_loss || "❌ PERIOD {period} LOSS!");
    resultText = resultText.replace(/{period}/g, shortOldPeriod); 

    let stickList = [];
    if (config.stickers_enabled && config.stickers) {
        if (isWin && oldPred === "BIG") stickList = config.stickers.bigWin || [];
        else if (isWin && oldPred === "SMALL") stickList = config.stickers.smallWin || [];
        else stickList = config.stickers.loss || [];
        stickList = stickList.filter(s => s && s.trim() !== ""); 
    }

    const sendStickersFunc = async () => {
        for(let i = 0; i < stickList.length; i++) {
            await sendStickerToTelegram(stickList[i]);
            await sleep(1000); 
        }
    };

    const sendResultTextFunc = async () => {
        if (config.msg_winloss_enabled !== false) { 
            await sendMsgToTelegram(resultText);
            await sleep(800);
        }
    };

    if (config.sequence_mode === "sticker_first") {
        await sendStickersFunc();
        await sendResultTextFunc();
    } else {
        await sendResultTextFunc();
        await sendStickersFunc();
    }

    if (isNumWin && config.stickers_enabled && config.stickers.numStickers) {
        let jpSticker = config.stickers.numStickers[winningNum];
        if (jpSticker && jpSticker.trim() !== "") {
            await sleep(500);
            await sendStickerToTelegram(jpSticker);
            await sleep(1000);
        }
    }

    await sleep(1000);

    let signalMsg = config.msg_signal || "Period: {period}\nPrediction: {result}\nLucky Numbers: {number}";
    signalMsg = signalMsg.replace(/{period}/g, shortNextPeriod).replace(/{result}/g, fancyNextPred).replace(/{number}/g, fancyNextNumText);
    
    await sendMsgToTelegram(signalMsg);
    console.log(`[SUCCESS] Forwarded signals for ${server} to Telegram.`);
}

async function fetchServerCoreData(serverType) {
    try {
        const responseData = await fetchLotteryData(APIS[serverType]);
        if (!responseData || !responseData.data || !responseData.data.list) return; // ডাটা না পেলে স্কিপ করবে
        
        const list = responseData.data.list;
        const latest = list[0];
        const actualPeriod = latest.issueNumber;
        const actualNum = parseInt(latest.number);
        const actualSize = actualNum >= 5 ? "BIG" : "SMALL";

        let sData = state[serverType];

        if (sData.p && sData.p !== actualPeriod) {
            let isWin = false;
            let isNumWin = false;
            let oldPred = sData.pred;
            let oldPeriod = sData.nextPStr; 

            if (sData.pred) {
                isWin = (sData.pred === actualSize);
                if (sData.predNum && sData.predNum.includes(actualNum)) isNumWin = true;

                if(sData.history.length > 0 && sData.history[0].p === sData.nextPStr) {
                    sData.history[0].status = isNumWin ? 'NUM-WIN' : (isWin ? 'WIN' : 'LOSS');
                    sData.history[0].actN = actualNum; 
                }
            }

            sData.p = actualPeriod;
            let calc = calculatePrediction(list);
            sData.pred = calc.size;
            sData.predNum = calc.nums;
            const nextPeriodStr = (BigInt(actualPeriod) + 1n).toString();
            sData.nextPStr = nextPeriodStr;
            
            sData.history.unshift({ p: nextPeriodStr, s: sData.pred, n: sData.predNum, status: 'WAIT', actN: '-' });
            if(sData.history.length > 50) sData.history.pop();

            if (oldPred) {
                await handleTelegramSequence(serverType, oldPeriod, oldPred, isWin, isNumWin, actualNum, nextPeriodStr, sData.pred, sData.predNum);
            }

        } else if (!sData.p) {
            sData.p = actualPeriod;
            let calc = calculatePrediction(list);
            sData.pred = calc.size;
            sData.predNum = calc.nums;
            sData.nextPStr = (BigInt(actualPeriod) + 1n).toString();
            sData.history.unshift({ p: sData.nextPStr, s: sData.pred, n: sData.predNum, status: 'WAIT', actN: '-' });
            console.log(`✅ [${serverType}] Data Fetched & UI Updated!`);
        }
    } catch (e) {}
}

setInterval(() => fetchServerCoreData('30S'), 2000);
setInterval(() => fetchServerCoreData('1M'), 3000);
setInterval(() => fetchServerCoreData('3M'), 5000);
setInterval(() => fetchServerCoreData('5M'), 7000);

// API for Frontend UI
app.get('/api/state', (req, res) => { res.json(state); });

app.get('/', (req, res) => {
    res.send(`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
    <title>VIP WINGO PREDICTOR</title>
    <link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css" rel="stylesheet">
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Orbitron:wght@500;700;900&family=Poppins:wght@400;600;800&display=swap');
        * { margin: 0; padding: 0; box-sizing: border-box; font-family: 'Poppins', sans-serif; -webkit-tap-highlight-color: transparent; }
        body { background: #0b0c10; color: #fff; display: flex; flex-direction: column; align-items: center; min-height: 100vh; overflow-x: hidden; position: relative; padding-bottom: 50px; }
        body::before { content: ''; position: fixed; top: -50%; left: -50%; width: 200%; height: 200%; background: radial-gradient(circle at 50% 50%, rgba(31, 222, 203, 0.05), transparent 60%); animation: rotateBg 30s linear infinite; z-index: -1; pointer-events: none; }
        @keyframes rotateBg { 100% { transform: rotate(360deg); } }
        .app-container { width: 100%; max-width: 450px; padding: 15px; margin-top: 20px;}
        .tab-wrapper { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 20px; }
        .tab-btn { flex: 1; background: #1f2833; border: 2px solid #45a29e; color: #c5c6c7; border-radius: 30px; padding: 12px 5px; font-weight: 800; font-size: 13px; cursor: pointer; transition: 0.3s; text-align: center; box-shadow: 0 5px 15px rgba(0,0,0,0.5); font-family: 'Orbitron', sans-serif; }
        .tab-btn.active { background: linear-gradient(135deg, #66fcf1, #45a29e); color: #0b0c10; border-color: #66fcf1; box-shadow: 0 0 20px rgba(102, 252, 241, 0.6); transform: scale(1.05); }
        .glass-card { background: rgba(31, 40, 51, 0.8); backdrop-filter: blur(10px); border-radius: 20px; padding: 20px; border: 1px solid rgba(102, 252, 241, 0.2); box-shadow: 0 10px 30px rgba(0,0,0,0.5); margin-bottom: 15px; }
        .header-info { display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px; border-bottom: 1px dashed #45a29e; padding-bottom: 10px;}
        .server-name { font-size: 14px; font-weight: 800; color: #66fcf1; text-transform: uppercase; font-family: 'Orbitron'; }
        .status-badge { background: #00ff41; color: #000; padding: 3px 10px; border-radius: 10px; font-size: 10px; font-weight: bold;}
        .timer-row { display: flex; justify-content: space-between; align-items: center; }
        .period-box h4 { font-size: 11px; color: #aaa; margin-bottom: 2px; }
        .period-box span { font-size: 18px; font-weight: 800; font-family: 'Orbitron'; color: #fff;}
        .timer-box { background: rgba(0,0,0,0.5); padding: 8px 15px; border-radius: 10px; border: 1px solid #66fcf1; }
        .timer-box span { font-size: 24px; font-weight: 900; color: #66fcf1; font-family: 'Orbitron'; }
        .pred-container { text-align: center; position: relative; padding: 15px 0; }
        .pred-text { font-size: 40px; font-weight: 900; text-transform: uppercase; letter-spacing: 2px; margin: 10px 0; transition: 0.3s;}
        .num-text { font-size: 20px; font-weight: bold; color: #fff; background: rgba(255,255,255,0.1); padding: 5px 20px; border-radius: 30px; display: inline-block; border: 1px dashed #ff00ff; margin-top: 5px; }
        .is-big { color: #ffd700; text-shadow: 0 0 30px rgba(255, 215, 0, 0.8); }
        .is-small { color: #00e5ff; text-shadow: 0 0 30px rgba(0, 229, 255, 0.8); }
        .is-wait { color: #888; }
        .history-wrap { max-height: 250px; overflow-y: auto; }
        table { width: 100%; border-collapse: collapse; text-align: center; margin-top: 5px; }
        th { font-size: 11px; color: #45a29e; padding: 8px; border-bottom: 1px dashed #333; font-family: 'Orbitron'; }
        td { font-size: 13px; font-weight: 700; padding: 10px 8px; border-bottom: 1px solid rgba(255,255,255,0.05); }
        .t-win { color: #00ff41; background: rgba(0,255,65,0.1); padding: 3px 8px; border-radius: 5px; }
        .t-num-win { color: #ff00ff; background: rgba(255,0,255,0.1); padding: 3px 8px; border-radius: 5px; font-weight: 900;}
        .t-loss { color: #ff003c; background: rgba(255,0,60,0.1); padding: 3px 8px; border-radius: 5px; }
        .t-wait { color: #888; }
    </style>
</head>
<body>

    <div class="app-container">
        <div class="tab-wrapper">
            <div class="tab-btn active" onclick="switchServer('30S', this)">30s</div>
            <div class="tab-btn" onclick="switchServer('1M', this)">1 Min</div>
            <div class="tab-btn" onclick="switchServer('3M', this)">3 Min</div>
            <div class="tab-btn" onclick="switchServer('5M', this)">5 Min</div>
        </div>

        <div class="glass-card">
            <div class="header-info">
                <div class="server-name" id="serverTitle">WINGO 30 SECONDS</div>
                <div class="status-badge">BOT ONLINE</div>
            </div>
            
            <div class="timer-row">
                <div class="period-box">
                    <h4>Current Period</h4>
                    <span id="periodDisplay">Loading...</span>
                </div>
                <div class="timer-box">
                    <span id="timerDisplay">00:00</span>
                </div>
            </div>

            <div class="pred-container">
                <div class="pred-text is-wait" id="predResult">WAIT</div>
                <div class="num-text" id="numResult">Numbers: -</div>
            </div>
        </div>

        <div class="glass-card">
            <div class="history-wrap">
                <table>
                    <thead>
                        <tr><th>PERIOD</th><th>PREDICT</th><th>RESULT</th></tr>
                    </thead>
                    <tbody id="historyBody">
                        <tr><td colspan="3" style="color:#666;">Waiting...</td></tr>
                    </tbody>
                </table>
            </div>
        </div>
    </div>

    <script>
        let currentServer = '30S';
        
        function toFancySize(size) { return size === "BIG" ? "𝘽𝙄𝙂" : "𝙎𝙈𝘼𝙇𝙇"; }
        function toFancyNum(numStr) {
            const chars = ["𝟬","𝟭","𝟮","𝟯","𝟰","𝟱","𝟲","𝟳","𝟴","𝟵"];
            return String(numStr).split('').map(d => chars[parseInt(d)] || d).join('');
        }

        setInterval(() => {
            const d = new Date();
            const s = d.getSeconds();
            const m = d.getMinutes();
            let rem = 0;
            if(currentServer === '30S') rem = 30 - (s % 30);
            else if(currentServer === '1M') rem = 60 - s;
            else if(currentServer === '3M') rem = 180 - ((m % 3) * 60 + s);
            else if(currentServer === '5M') rem = 300 - ((m % 5) * 60 + s);
            if(rem === 60 || rem === 180 || rem === 300) rem = 0;
            
            let mDisp = Math.floor(rem / 60);
            let sDisp = rem % 60;
            document.getElementById('timerDisplay').innerText = (mDisp > 0 ? (mDisp < 10 ? '0'+mDisp : mDisp) + ':' : '') + (sDisp < 10 ? '0'+sDisp : sDisp);
            document.getElementById('timerDisplay').style.color = rem <= 5 ? '#ff003c' : '#66fcf1';
        }, 1000);

        async function fetchState() {
            try {
                const res = await fetch('/api/state');
                const data = await res.json();
                updateUI(data[currentServer]);
            } catch (e) {}
        }
        setInterval(fetchState, 1500);

        function updateUI(sData) {
            if(!sData || !sData.nextPStr) return;

            document.getElementById('periodDisplay').innerText = sData.nextPStr.slice(-5);
            
            const resEl = document.getElementById('predResult');
            resEl.innerText = toFancySize(sData.pred);
            resEl.className = 'pred-text ' + (sData.pred === 'BIG' ? 'is-big' : 'is-small');
            
            if(sData.predNum && sData.predNum.length > 0) {
                document.getElementById('numResult').innerText = \`Numbers: \${toFancyNum(sData.predNum[0])}-\${toFancyNum(sData.predNum[1])}\`;
            }

            let html = "";
            sData.history.forEach(item => {
                let sClass = item.status === 'WIN' ? 't-win' : (item.status === 'LOSS' ? 't-loss' : (item.status === 'NUM-WIN' ? 't-num-win' : 't-wait'));
                let colorClass = item.s === 'BIG' ? 'color:#ffd700;' : 'color:#00e5ff;';
                
                let predictShow = \`\${toFancySize(item.s)} [\${toFancyNum(item.n[0])}-\${toFancyNum(item.n[1])}]\`; 
                let actNShow = item.actN === '-' ? '-' : toFancyNum(item.actN);
                let resultShow = item.status === 'WAIT' ? 'WAIT' : \`\${item.status} (\${actNShow})\`;

                html += \`<tr>
                    <td>\${item.p.slice(-5)}</td>
                    <td style="\${colorClass}">\${predictShow}</td>
                    <td><span class="\${sClass}">\${resultShow}</span></td>
                </tr>\`;
            });
            document.getElementById('historyBody').innerHTML = html;
        }

        window.switchServer = (server, btnEl) => {
            currentServer = server;
            document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
            btnEl.classList.add('active');
            let titles = {'30S': 'WINGO 30 SECONDS', '1M': 'WINGO 1 MINUTE', '3M': 'WINGO 3 MINUTES', '5M': 'WINGO 5 MINUTES'};
            document.getElementById('serverTitle').innerText = titles[server];
            fetchState(); 
        };
    </script>
</body>
</html>
    `);
});

app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});
