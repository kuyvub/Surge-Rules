/*
 * 网易云音乐净化 - Surge http-response 脚本
 * 配合 NeteaseMusic.sgmodule 使用（需 binary-body-mode=1）
 *
 * eapi 响应体为 AES-128-ECB 密文（部分请求解密后还套了一层 gzip），
 * 这里解密 -> 改 JSON -> 重新加密后返回。没有改动时原样放行。
 */

// ---------------- 可调整的配置 ----------------

// 底部 Tab 白名单：只保留这些标题（首页在新版里叫「推荐」）
const KEEP_TABS = ["首页", "推荐", "我的"];
// 白名单匹配不到两个 Tab 时（标题改名了），退回按黑名单删除，避免底栏被清空
const DROP_TABS = ["发现", "漫游", "笔记", "动态", "播客", "关注", "云村", "社区", "直播", "会员", "商城", "听书", "视频"];

// 各个底部 Tab 页面内部要移除的子标签，按底部 Tab 的标题分别配置
const DROP_SUB_TABS = {
  首页: ["播客", "听书", "福利", "直播"], // 顶部：心动/推荐/音乐/播客/听书/福利
  推荐: ["播客", "听书", "福利", "直播"],
  我的: ["笔记"], // 中部：音乐/播客/笔记
};

// 首页（推荐页）保留的模块，其余全部移除
const KEEP_HOME_BLOCKS = [
  "PAGE_RECOMMEND_DAILY_RECOMMEND", // 每日推荐
  "PAGE_RECOMMEND_SPECIAL_CLOUD_VILLAGE_PLAYLIST", // 推荐歌单
  "PAGE_RECOMMEND_SHORTCUT", // 最近常听
  "PAGE_RECOMMEND_RADAR", // 雷达歌单
  "PAGE_RECOMMEND_RANK", // 排行榜
  // "PAGE_RECOMMEND_GREETING",     // 问候语
  // "HOMEPAGE_MUSIC_PARTNER",      // 音乐合伙人
  // "PAGE_RECOMMEND_MY_SHEET",     // 推荐专属歌单
  // "PAGE_RECOMMEND_COMBINATION",  // 你的专属歌单
];

// 旧版首页接口 (homepage/block/page) 中要移除的模块
const DROP_OLD_HOME = /BANNER|LIVE|PODCAST|VOICE|VIDEO|TOPIC|FUN_CLUB|YUNCUN|MUSIC_PARTNER|CALENDAR|HOT_COMMENT|VIP|FEED|MLOG|_AD\b|DRAGON_BALL/;

// ---------------- AES-128-ECB ----------------

const AES = (() => {
  const S = new Uint8Array(256);
  const SI = new Uint8Array(256);
  let p = 1;
  let q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q = (q ^ (q << 1)) & 0xff;
    q = (q ^ (q << 2)) & 0xff;
    q = (q ^ (q << 4)) & 0xff;
    if (q & 0x80) q ^= 0x09;
    const x = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
    S[p] = (x ^ 0x63) & 0xff;
  } while (p !== 1);
  S[0] = 0x63;
  for (let i = 0; i < 256; i++) SI[S[i]] = i;

  const mul = (a, b) => {
    let r = 0;
    while (b) {
      if (b & 1) r ^= a;
      a = ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
      b >>= 1;
    }
    return r;
  };
  const table = (n) => {
    const t = new Uint8Array(256);
    for (let i = 0; i < 256; i++) t[i] = mul(i, n);
    return t;
  };
  const M2 = table(2);
  const M3 = table(3);
  const M9 = table(9);
  const M11 = table(11);
  const M13 = table(13);
  const M14 = table(14);

  function expandKey(key) {
    const w = new Uint8Array(176);
    w.set(key);
    let rcon = 1;
    for (let i = 16; i < 176; i += 4) {
      let a = w[i - 4];
      let b = w[i - 3];
      let c = w[i - 2];
      let d = w[i - 1];
      if (i % 16 === 0) {
        const t = a;
        a = S[b] ^ rcon;
        b = S[c];
        c = S[d];
        d = S[t];
        rcon = M2[rcon];
      }
      w[i] = w[i - 16] ^ a;
      w[i + 1] = w[i - 15] ^ b;
      w[i + 2] = w[i - 14] ^ c;
      w[i + 3] = w[i - 13] ^ d;
    }
    return w;
  }

  const s = new Uint8Array(16);
  const t = new Uint8Array(16);

  function encryptBlock(w, buf, o) {
    for (let i = 0; i < 16; i++) s[i] = buf[o + i] ^ w[i];
    for (let r = 1; r <= 10; r++) {
      // SubBytes + ShiftRows
      for (let c = 0; c < 4; c++) {
        t[c * 4] = S[s[c * 4]];
        t[c * 4 + 1] = S[s[((c + 1) & 3) * 4 + 1]];
        t[c * 4 + 2] = S[s[((c + 2) & 3) * 4 + 2]];
        t[c * 4 + 3] = S[s[((c + 3) & 3) * 4 + 3]];
      }
      const k = r * 16;
      if (r < 10) {
        for (let c = 0; c < 16; c += 4) {
          const a = t[c];
          const b = t[c + 1];
          const d = t[c + 2];
          const e = t[c + 3];
          s[c] = M2[a] ^ M3[b] ^ d ^ e ^ w[k + c];
          s[c + 1] = a ^ M2[b] ^ M3[d] ^ e ^ w[k + c + 1];
          s[c + 2] = a ^ b ^ M2[d] ^ M3[e] ^ w[k + c + 2];
          s[c + 3] = M3[a] ^ b ^ d ^ M2[e] ^ w[k + c + 3];
        }
      } else {
        for (let i = 0; i < 16; i++) s[i] = t[i] ^ w[k + i];
      }
    }
    for (let i = 0; i < 16; i++) buf[o + i] = s[i];
  }

  function decryptBlock(w, buf, o) {
    for (let i = 0; i < 16; i++) s[i] = buf[o + i] ^ w[160 + i];
    for (let r = 9; r >= 0; r--) {
      // InvShiftRows + InvSubBytes
      for (let c = 0; c < 4; c++) {
        t[c * 4] = SI[s[c * 4]];
        t[c * 4 + 1] = SI[s[((c + 3) & 3) * 4 + 1]];
        t[c * 4 + 2] = SI[s[((c + 2) & 3) * 4 + 2]];
        t[c * 4 + 3] = SI[s[((c + 1) & 3) * 4 + 3]];
      }
      const k = r * 16;
      for (let i = 0; i < 16; i++) t[i] ^= w[k + i];
      if (r > 0) {
        for (let c = 0; c < 16; c += 4) {
          const a = t[c];
          const b = t[c + 1];
          const d = t[c + 2];
          const e = t[c + 3];
          s[c] = M14[a] ^ M11[b] ^ M13[d] ^ M9[e];
          s[c + 1] = M9[a] ^ M14[b] ^ M11[d] ^ M13[e];
          s[c + 2] = M13[a] ^ M9[b] ^ M14[d] ^ M11[e];
          s[c + 3] = M11[a] ^ M13[b] ^ M9[d] ^ M14[e];
        }
      } else {
        for (let i = 0; i < 16; i++) s[i] = t[i];
      }
    }
    for (let i = 0; i < 16; i++) buf[o + i] = s[i];
  }

  return {
    // 返回去掉 PKCS7 填充后的明文；密文不合法时抛错
    decrypt(key, data) {
      if (data.length === 0 || data.length % 16 !== 0) throw new Error("密文长度不是 16 的倍数");
      const w = expandKey(key);
      const out = new Uint8Array(data);
      for (let o = 0; o < out.length; o += 16) decryptBlock(w, out, o);
      const pad = out[out.length - 1];
      if (pad < 1 || pad > 16) throw new Error("PKCS7 填充不合法");
      for (let i = out.length - pad; i < out.length; i++) {
        if (out[i] !== pad) throw new Error("PKCS7 填充不合法");
      }
      return out.subarray(0, out.length - pad);
    },
    encrypt(key, data) {
      const w = expandKey(key);
      const pad = 16 - (data.length % 16);
      const out = new Uint8Array(data.length + pad);
      out.set(data);
      out.fill(pad, data.length);
      for (let o = 0; o < out.length; o += 16) encryptBlock(w, out, o);
      return out;
    },
  };
})();

// ---------------- UTF-8 ----------------

function utf8Decode(bytes) {
  const units = new Uint16Array(bytes.length);
  let n = 0;
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i++];
    let cp;
    if (b < 0x80) cp = b;
    else if (b < 0xe0) cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
    else if (b < 0xf0) cp = ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    else cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    if (cp > 0xffff) {
      cp -= 0x10000;
      units[n++] = 0xd800 | (cp >> 10);
      units[n++] = 0xdc00 | (cp & 0x3ff);
    } else {
      units[n++] = cp;
    }
  }
  let str = "";
  for (let i = 0; i < n; i += 8192) {
    str += String.fromCharCode.apply(null, units.subarray(i, Math.min(n, i + 8192)));
  }
  return str;
}

function utf8Encode(str) {
  const out = new Uint8Array(str.length * 3);
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp < 0xdc00 && i + 1 < str.length) {
      const lo = str.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo < 0xe000) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) {
      out[n++] = cp;
    } else if (cp < 0x800) {
      out[n++] = 0xc0 | (cp >> 6);
      out[n++] = 0x80 | (cp & 0x3f);
    } else if (cp < 0x10000) {
      out[n++] = 0xe0 | (cp >> 12);
      out[n++] = 0x80 | ((cp >> 6) & 0x3f);
      out[n++] = 0x80 | (cp & 0x3f);
    } else {
      out[n++] = 0xf0 | (cp >> 18);
      out[n++] = 0x80 | ((cp >> 12) & 0x3f);
      out[n++] = 0x80 | ((cp >> 6) & 0x3f);
      out[n++] = 0x80 | (cp & 0x3f);
    }
  }
  return out.subarray(0, n);
}

// ---------------- 响应体编解码 ----------------

const KEY = utf8Encode("e82ckenh8dichen8");

// 返回 { obj, encrypted, gzipped }；回写时按原样重新 gzip、加密，保持和服务器返回的格式一致
function decodeBody(body) {
  let bytes = typeof body === "string" ? utf8Encode(body) : new Uint8Array(body);
  let encrypted = false;
  let gzipped = false;
  // 明文 JSON 以 { 开头，否则按密文处理
  if (bytes[0] !== 0x7b) {
    bytes = AES.decrypt(KEY, bytes);
    encrypted = true;
    // 带 x-aeapi 的请求，解密后是 gzip
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      bytes = new Uint8Array($utils.ungzip(bytes));
      gzipped = true;
    }
  }
  return { obj: JSON.parse(utf8Decode(bytes)), encrypted, gzipped };
}

function encodeBody(obj, encrypted, gzipped) {
  let bytes = utf8Encode(JSON.stringify(obj));
  if (!encrypted) return bytes;
  if (gzipped) bytes = gzipStore(bytes);
  return AES.encrypt(KEY, bytes);
}

// Surge 只提供 $utils.ungzip，这里用「不压缩」的 deflate 块自己封一层合法的 gzip
function gzipStore(data) {
  const blocks = Math.max(1, Math.ceil(data.length / 65535));
  const out = new Uint8Array(10 + data.length + blocks * 5 + 8);
  out.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]);
  let n = 10;
  for (let i = 0; i < blocks; i++) {
    const start = i * 65535;
    const len = Math.min(65535, data.length - start);
    out[n++] = i === blocks - 1 ? 1 : 0;
    out[n++] = len & 0xff;
    out[n++] = len >> 8;
    out[n++] = ~len & 0xff;
    out[n++] = (~len >> 8) & 0xff;
    out.set(data.subarray(start, start + len), n);
    n += len;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = ~crc >>> 0;
  for (let k = 0; k < 4; k++) out[n++] = (crc >>> (8 * k)) & 0xff;
  for (let k = 0; k < 4; k++) out[n++] = (data.length >>> (8 * k)) & 0xff;
  return out;
}

// ---------------- 各接口的处理 ----------------
// 每个处理函数直接修改传入的响应对象，有改动时返回 true

function filterTabs(list) {
  const kept = list.filter((i) => KEEP_TABS.includes(i.title));
  return kept.length >= 2 ? kept : list.filter((i) => !DROP_TABS.includes(i.title));
}

// 递归遍历 node，把对象数组里 title 命中 drop 的元素删掉（不会把数组删空）
function pruneByTitle(node, drop) {
  let changed = false;
  if (Array.isArray(node)) {
    node.forEach((child) => {
      if (pruneByTitle(child, drop)) changed = true;
    });
  } else if (node && typeof node === "object") {
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (Array.isArray(value)) {
        const kept = value.filter((i) => !(i && typeof i === "object" && drop.includes(i.title)));
        if (kept.length > 0 && kept.length !== value.length) {
          node[key] = kept;
          changed = true;
        }
      }
      if (pruneByTitle(node[key], drop)) changed = true;
    }
  }
  return changed;
}

function filterCodeOrder(json, keep) {
  try {
    return JSON.stringify(JSON.parse(json).filter(keep));
  } catch (e) {
    return json;
  }
}

const HANDLERS = {
  // 底部 Tab
  "/link/home/framework/tab": (o) => {
    const list = o.data && o.data.commonResourceList;
    if (!Array.isArray(list)) return false;
    const tabs = filterTabs(list);
    let changed = tabs.length !== list.length;
    for (const tab of tabs) {
      const drop = DROP_SUB_TABS[tab.title];
      if (drop && pruneByTitle(tab, drop)) changed = true;
    }
    o.data.commonResourceList = tabs;
    return changed;
  },

  // 首页顶部标签（心动/推荐/音乐/播客/听书/福利），新版从底部 Tab 接口里拆出来了
  "/link/home/framework/top/tab": (o) => {
    const list = o.data && o.data.commonResourceList;
    if (!Array.isArray(list)) return false;
    const kept = list.filter((i) => !DROP_SUB_TABS["首页"].includes(i.title));
    // 不把顶部标签删空
    if (kept.length === 0 || kept.length === list.length) return false;
    o.data.commonResourceList = kept;
    return true;
  },

  // 首页（推荐页）
  "/link/page/rcmd/resource/show": (o) => {
    const blocks = o.data && o.data.blocks;
    if (!Array.isArray(blocks)) return false;
    const kept = blocks.filter((b) => KEEP_HOME_BLOCKS.includes(b.bizCode));
    // 一个都没匹配上说明模块代号变了，不动它，避免首页空白
    if (kept.length === 0) return false;
    o.data.blocks = kept;
    if (typeof o.data.blockCodeOrderList === "string") {
      o.data.blockCodeOrderList = filterCodeOrder(o.data.blockCodeOrderList, (c) => KEEP_HOME_BLOCKS.includes(c));
    }
    return true;
  },

  // 首页下拉刷新
  "/link/page/rcmd/block/resource/multi/refresh": (o) => {
    if (!Array.isArray(o.data)) return false;
    const before = o.data.length;
    o.data = o.data.filter((b) => KEEP_HOME_BLOCKS.includes(b.blockCode));
    return o.data.length !== before;
  },

  // 旧版首页
  "/homepage/block/page": (o) => {
    const blocks = o.data && o.data.blocks;
    if (!Array.isArray(blocks)) return false;
    o.data.blocks = blocks.filter((b) => !DROP_OLD_HOME.test(b.blockCode || ""));
    return o.data.blocks.length !== blocks.length;
  },

  // 发现页横幅
  "/link/page/discovery/resource/show": (o) => {
    if (!o.data) return false;
    const isBanner = (c) => /BANNER/.test(c || "");
    if (Array.isArray(o.data.blocks)) o.data.blocks = o.data.blocks.filter((b) => !isBanner(b.bizCode));
    if (typeof o.data.blockCodeOrderList === "string") {
      o.data.blockCodeOrderList = filterCodeOrder(o.data.blockCodeOrderList, (c) => !isBanner(c));
    }
    return true;
  },

  // 「我的」页顶部横幅广告
  "/link/position/show/resource": (o) => {
    const r = o.data && o.data.crossPlatformResource;
    if (!r || r.positionCode !== "MyPageBar") return false;
    o.data.crossPlatformResource = {};
    return true;
  },

  // 「我的」页中部标签（音乐/播客/笔记）：去掉 DROP_SUB_TABS.我的 里列出的项
  "/mine/page/tab/nums/count": (o) => {
    if (!o.data || typeof o.data !== "object") return false;
    let changed = false;
    for (const key of Object.keys(o.data)) {
      const tab = o.data[key];
      if (tab && typeof tab === "object" && DROP_SUB_TABS["我的"].includes(tab.name)) {
        o.data[key] = null;
        changed = true;
      }
    }
    // 临时诊断：给「播客」加个标记，用来确认 App 是否采用了修改后的响应
    if (o.data.djTab && o.data.djTab.name) o.data.djTab.name += "·";
    return changed;
  },

  // 「我的」页会员卡片上的开通/升级引导
  "/vipnewcenter/app/resource/newaccountpage": (o) => {
    if (!o.data) return false;
    if (o.data.mainTitle) {
      o.data.mainTitle.imgUrl = "";
      o.data.mainTitle.jumpUrl = "";
    }
    if (o.data.subTitle) o.data.subTitle.carousels = [];
    o.data.buttonTitle = {};
    return true;
  },

  // 以下几个通常出现在 /batch 聚合响应里
  "/ad/get": (o) => setData(o, { code: 200, ads: {} }),
  "/social/event/bff/ad/resources": (o) => setData(o, {}),
  "/vipmall/couponcfg/get": (o) => setData(o, {}), // 优惠券入口
  "/comment/tips/v2/get": (o) => setData(o, { count: 0, offset: 0, records: [] }),
  "/comment/feed/inserted/resources": (o) => {
    if (o.trp && o.trp.rules) o.trp.rules = [];
    return setData(o, {});
  },
  "/event/rcmd/topic/list": (o) => {
    if (!o.data || !o.data.topicList) return false;
    o.data.topicList = [];
    return true;
  },
  "/platform/song/bff/grading/song/order/entrance": (o) => {
    if (!o.data || !o.data.songOrderEntrance) return false;
    o.data.songOrderEntrance = {};
    return true;
  },
};

function setData(o, value) {
  if (!o.data) return false;
  o.data = value;
  return true;
}

// 对单个接口响应套用处理函数；路径出错不影响其他接口
function apply(path, o) {
  const handler = HANDLERS[path];
  if (!handler || !o || typeof o !== "object") return false;
  try {
    return handler(o);
  } catch (e) {
    console.log(`[网易云净化] 处理 ${path} 出错: ${e.message}`);
    return false;
  }
}

function process(url, obj) {
  // 新版 App 的大部分接口走 /xeapi/，旧的 /eapi/、/weapi/、/api/ 仍在用
  const m = url.match(/^https?:\/\/[^/]+\/[wx]?e?api(\/[^?]+)/);
  if (!m) return false;
  const path = m[1].replace(/\/$/, "");
  if (path !== "/batch") return apply(path, obj);
  // batch 响应：{ "/api/xxx": {...}, "/api/yyy": {...} }
  let changed = false;
  for (const key of Object.keys(obj)) {
    if (apply(key.replace(/^\/api/, ""), obj[key])) changed = true;
  }
  return changed;
}

// ---------------- 调试：查找某个文字来自哪个接口 ----------------
// 由 NeteaseMusicDebug.sgmodule 以 argument=find=关键字 调用，只读不改

function findPaths(node, keyword, path, out) {
  if (out.length >= 6) return;
  if (typeof node === "string") {
    if (node === keyword) {
      out.push(path);
    } else if ((node[0] === "{" || node[0] === "[") && node.includes(keyword)) {
      // 字段里嵌了一层 JSON 字符串
      try {
        findPaths(JSON.parse(node), keyword, `${path}<json>`, out);
      } catch (e) {}
    }
  } else if (Array.isArray(node)) {
    node.forEach((child, i) => findPaths(child, keyword, `${path}[${i}]`, out));
  } else if (node && typeof node === "object") {
    for (const key of Object.keys(node)) findPaths(node[key], keyword, path ? `${path}.${key}` : key, out);
  }
}

function debugFind(keyword, url, obj) {
  const out = [];
  findPaths(obj, keyword, "", out);
  if (out.length === 0) return;
  const api = url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "");
  const text = out.join("\n");
  console.log(`[网易云调试] 「${keyword}」出现在 ${api}\n${text}`);
  $notification.post("网易云调试", api, text);
}

// ---------------- 入口 ----------------

(() => {
  let result = {};
  try {
    const body = $response.body;
    const find = typeof $argument === "string" && $argument.match(/find=([^&]+)/);
    if (body && body.length > 0) {
      const { obj, encrypted, gzipped } = decodeBody(body);
      if (find) debugFind(find[1].trim(), $request.url, obj);
      else if (process($request.url, obj)) result = { body: encodeBody(obj, encrypted, gzipped) };
    }
  } catch (e) {
    // 任何失败都原样放行，不影响 App 正常使用
    console.log(`[网易云净化] ${$request.url} 失败: ${e.message}`);
  }
  $done(result);
})();
