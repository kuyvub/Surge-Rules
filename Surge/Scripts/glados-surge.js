// GLaDOS for Surge. The session is stored on this device only.
(() => {
  'use strict';

  const origin = 'https://glados.cloud';
  const page = origin + '/console/checkin';
  const pointsPath = '/api/user/points';
  const checkinPath = '/api/user/checkin';
  const sessionKey = 'glados.surge.session';
  const scheduleKey = 'glados.surge.schedule';
  const offset = 8 * 60 * 60 * 1000;
  const plan = { id: 'plan500', points: 500, days: 100 };
  const verification = '官网要求 Cloudflare 人机验证，请打开积分页完成签到。';

  function notify(title, lines) {
    const message = lines.filter(Boolean).join('\n');
    console.log(`GLaDOS ${title}\n${message}`);
    $notification.post('GLaDOS 积分签到', title, message, { url: page });
  }

  function load(key) {
    try {
      return JSON.parse($persistentStore.read(key) || 'null');
    } catch (_) {
      return null;
    }
  }

  function save(value, key) {
    if (!$persistentStore.write(JSON.stringify(value), key)) {
      throw new Error('Surge 本地存储写入失败。');
    }
  }

  function number(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function chinaTime(time) {
    return new Date(time + offset);
  }

  function chinaDay(time) {
    return chinaTime(time).toISOString().slice(0, 10);
  }

  function dueForDailyRun(now, day) {
    const time = chinaTime(now);
    if (time.getUTCHours() !== 8) return false;
    let schedule = load(scheduleKey);
    if (!schedule || schedule.day !== day) {
      schedule = { day, minute: 6 * Math.floor(Math.random() * 10), attempted: false };
      save(schedule, scheduleKey);
    }
    if (schedule.attempted || time.getUTCMinutes() < schedule.minute) return false;
    save({ ...schedule, attempted: true }, scheduleKey);
    return true;
  }

  function parsePoints(result) {
    const balance = number(result.points);
    if (result.code !== 0 || balance === null || !Array.isArray(result.history)) {
      if (result.code !== 0) throw apiError(result, '无法查询积分');
      throw new Error('官网积分接口没有返回完整的余额及流水。');
    }
    return { balance, history: result.history, plans: result.plans };
  }

  function captureSession() {
    if ($request.url !== origin + pointsPath || $request.method !== 'GET' || $response.status !== 200) return;
    try {
      parsePoints(JSON.parse($response.body));
    } catch (_) {
      return;
    }

    const headers = Object.fromEntries(Object.entries($request.headers)
      .map(([key, value]) => [key.toLowerCase(), value]));
    const cookie = headers.cookie;
    const userAgent = headers['user-agent'];
    if (!cookie || !userAgent) return;
    const current = load(sessionKey);
    if (current && current.cookie === cookie && current.userAgent === userAgent) return;

    save({ cookie, userAgent }, sessionKey);
    notify('已保存官网登录状态', ['可运行「GLaDOS 积分查询」查看今日签到及余额。']);
  }

  function request(session, path, payload) {
    const options = {
      url: origin + path,
      timeout: 8,
      'auto-cookie': false,
      'auto-redirect': false,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Cache-Control': 'no-cache',
        Cookie: session.cookie,
        Referer: page,
        'User-Agent': session.userAgent,
      },
    };
    if (payload) {
      options.headers.Origin = origin;
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(payload);
    }

    return new Promise((resolve, reject) => {
      $httpClient[payload ? 'post' : 'get'](options, (error, response, body) => {
        const status = response && response.status;
        if (error || !status) return reject(new Error('连接 GLaDOS 失败或超时。'));
        if (status === 401 || (status >= 300 && status < 400)) {
          return reject(new Error('登录状态已失效，请登录官网并刷新积分页。'));
        }
        if (status === 403) {
          return reject(new Error('官网拒绝请求，请在积分页检查登录状态和人机验证。'));
        }
        if (status < 200 || status >= 300) return reject(new Error(`官网请求失败（HTTP ${status}）。`));
        try {
          const result = JSON.parse(body);
          if (!result || typeof result.code !== 'number') throw new Error();
          resolve(result);
        } catch (_) {
          reject(new Error('官网返回了无法识别的结果，请查看积分页。'));
        }
      });
    });
  }

  function apiError(result, context) {
    if (result.reason === 'turnstile') return new Error(verification);
    if (result.reason === 'device-mismatch' || result.message === '没有权限') {
      return new Error('请在原浏览器重新登录 glados.cloud 并刷新积分页。');
    }
    return new Error(`${context}（官网代码 ${result.code}）。`);
  }

  async function readPoints(session) {
    // The query parameter keeps this request out of the browser session-capture rule.
    return parsePoints(await request(session, pointsPath + '?source=surge-task'));
  }

  function checkinFromHistory(history, day) {
    let undated = false;
    for (const item of history) {
      if (!item || typeof item.business !== 'string' || !item.business.includes('checkin')) continue;
      const stamp = number(item.time);
      const time = stamp === null ? Date.parse(item.time) : stamp;
      if (!Number.isFinite(time) || Math.abs(time) > 8.64e15 - offset) {
        undated = true;
        continue;
      }
      if (chinaDay(time) === day) return { checked: true, points: number(item.change) };
    }
    return { checked: undated ? null : false, points: null };
  }

  async function newCheckin(session, markSubmitted) {
    const challenge = await request(session, checkinPath + '/challenge');
    const receivedAt = Date.now();
    if (challenge.code !== 0) throw apiError(challenge, '无法获取签到信息');
    if (challenge.turnstile) throw new Error(verification);

    const wait = 2600;
    const margin = 30000;
    const ttl = number(challenge.ttl ?? 300000);
    if (typeof challenge.nonce !== 'string' || !challenge.nonce || ttl === null || ttl <= margin + wait) {
      throw new Error('官网未提供有效的签到凭据。');
    }
    await new Promise(resolve => setTimeout(resolve, wait));
    if (Date.now() - receivedAt >= ttl - margin) throw new Error('官网签到凭据已过期。');

    markSubmitted();
    const result = await request(session, checkinPath, {
      token: 'glados.cloud',
      nonce: challenge.nonce,
      proof: sha256(challenge.nonce + '.glados-observe-v1'),
      tsState: 'off',
    });
    const repeated = result.repeated === true
      || (result.code === 1 && /checkin repeats|today.?s observation logged|今日已签到/i.test(result.message || ''));
    if (repeated) return { checked: true, points: null };
    if (result.code !== 0 || /please checkin via/i.test(result.message || '')) {
      throw apiError(result, '官网未确认签到');
    }
    return { checked: true, points: number(result.points ?? result.breakdown?.points) };
  }

  async function exchange(session, snapshot) {
    const offered = snapshot.plans && snapshot.plans[plan.id];
    if (offered && (number(offered.points) !== plan.points || number(offered.days) !== plan.days)) {
      return { message: '官网的 500 分兑换档位已变更，请在积分页查看。' };
    }

    let result;
    try {
      result = await request(session, '/api/user/exchange', { planType: plan.id });
    } catch (_) {
      const latest = await readPoints(session).catch(() => null);
      return { balance: latest?.balance, message: '兑换结果待确认，请查看官网积分流水。' };
    }
    if (result.code !== 0) {
      return { message: `官网未确认兑换（代码 ${result.code}）。` };
    }

    let balance = number(result.points);
    if (balance === null) balance = (await readPoints(session).catch(() => null))?.balance;
    return { balance, message: `兑换成功，消耗 ${plan.points} 分，延长 ${plan.days} 天。` };
  }

  async function run() {
    const now = Date.now();
    const day = chinaDay(now);
    const automatic = $script.type === 'cron' && typeof $trigger === 'undefined';
    if (automatic && !dueForDailyRun(now, day)) return;

    const session = load(sessionKey);
    if (!session?.cookie || !session.userAgent) {
      throw new Error('请用浏览器登录 glados.cloud 并刷新签到页，让 Surge 保存登录状态。');
    }

    let snapshot = await readPoints(session);
    let checkin = checkinFromHistory(snapshot.history, day);
    let signMessage;
    let exchangeMessage;
    let freshBalance = true;
    if (automatic && checkin.checked === false) {
      let submitted = false;
      try {
        checkin = await newCheckin(session, () => { submitted = true; });
      } catch (error) {
        signMessage = error.message;
        if (submitted) checkin.checked = null;
      }

      if (submitted) {
        try {
          snapshot = await readPoints(session);
          const logged = checkinFromHistory(snapshot.history, day);
          if (logged.checked) {
            checkin = { checked: true, points: logged.points ?? checkin.points };
          }
        } catch (_) {
          freshBalance = false;
        }
      }
    }

    let balanceLine = freshBalance ? `总积分 ${snapshot.balance}` : `签到前总积分 ${snapshot.balance}，最新余额读取失败`;
    if (automatic && freshBalance && snapshot.balance >= plan.points) {
      const result = await exchange(session, snapshot);
      exchangeMessage = result.message;
      if ('balance' in result) {
        balanceLine = typeof result.balance === 'number'
          ? `总积分 ${result.balance}（兑换前 ${snapshot.balance}）`
          : `兑换前总积分 ${snapshot.balance}，兑换后余额待查询`;
      }
    }

    const title = checkin.checked ? '今日已签到' : checkin.checked === false ? '今日未签到' : '今日签到状态待确认';
    const earned = checkin.points === null ? (checkin.checked === false ? '0' : '待查询') : `+${checkin.points}`;
    notify(title, [`今日签到积分 ${earned}`, balanceLine, signMessage, exchangeMessage]);
  }

  // SHA-256 used by the site when it has not requested Turnstile.
  function sha256(input) {
    const constants = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    const hash = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const bytes = encodeURIComponent(input).replace(/%([0-9A-F]{2})/g,
      (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    const blocks = new DataView(new ArrayBuffer(Math.ceil((bytes.length + 9) / 64) * 64));
    for (let i = 0; i < bytes.length; i++) blocks.setUint8(i, bytes.charCodeAt(i));
    blocks.setUint8(bytes.length, 0x80);
    blocks.setUint32(blocks.byteLength - 8, Math.floor(bytes.length / 0x20000000));
    blocks.setUint32(blocks.byteLength - 4, bytes.length * 8);

    const words = new Uint32Array(64);
    const rotate = (x, n) => (x >>> n) | (x << (32 - n));
    for (let offset = 0; offset < blocks.byteLength; offset += 64) {
      for (let i = 0; i < 16; i++) words[i] = blocks.getUint32(offset + i * 4);
      for (let i = 16; i < 64; i++) {
        const x = words[i - 15];
        const y = words[i - 2];
        const sigma0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
        const sigma1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
        words[i] = words[i - 16] + sigma0 + words[i - 7] + sigma1;
      }

      let [a, b, c, d, e, f, g, h] = hash;
      for (let i = 0; i < 64; i++) {
        const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
        const choose = (e & f) ^ (~e & g);
        const t1 = h + sum1 + choose + constants[i] + words[i];
        const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const t2 = sum0 + majority;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      const state = [a, b, c, d, e, f, g, h];
      for (let i = 0; i < hash.length; i++) hash[i] += state[i];
    }
    return Array.from(hash, word => word.toString(16).padStart(8, '0')).join('');
  }

  Promise.resolve()
    .then(() => ($script.type === 'http-response' ? captureSession() : run()))
    .catch(error => notify('任务未完成', [error.message]))
    .finally(() => $done());
})();
