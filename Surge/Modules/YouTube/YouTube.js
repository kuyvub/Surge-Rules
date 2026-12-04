/*
 * YouTube 净化 - Surge http-response 脚本
 * 配合 YouTube.sgmodule 使用
 *
 * 同时处理两套客户端协议：
 * 1. iOS YouTube 官方 App (youtubei.googleapis.com)：二进制 Protobuf 线格式无损过滤
 *    - 剥离 player / get_watch 贴片广告 (adPlacements / playerAds / adSlots)
 *    - 剥离 browse / next / search 信息流、搜索顶部、播放页下方的「赞助商广告」卡片与广告面板
 *      （覆盖首屏 sectionList / richGrid、下拉刷新 reloadContinuation、上滑加载 appendContinuation，
 *       以及无 videoContent 的图文/应用推广卡片，无 EML 白名单污染问题）
 *    - 剥离 Shorts (reel_watch_sequence) 广告视频
 * 2. 手机浏览器网页版 (m.youtube.com / www.youtube.com)：
 *    - 递归清理 /youtubei/v1/* JSON 中的赞助商卡片、Litho 广告节点与贴片字段（不受 512KB 限制）
 *    - 解析并净化首屏 HTML 内联的十六进制转义 ytInitialData / ytInitialPlayerResponse，
 *      自动提取页面 CSP nonce 注入防漏样式与跳过守卫脚本
 */

(() => {
  const url = ($request && $request.url) || "";
  const headers = ($response && $response.headers) || {};
  const contentType = (headers["Content-Type"] || headers["content-type"] || "").toLowerCase();

  // ==================== 字节匹配工具（用于二进制 Protobuf） ====================

  function asciiBytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const c2 = str.charCodeAt(++i);
        const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return Uint8Array.from(out);
  }

  function utf8Decode(bytes) {
    if (!bytes) return "";
    if (typeof TextDecoder !== "undefined") {
      return new TextDecoder("utf-8").decode(bytes);
    }
    let out = "";
    let i = 0;
    const len = bytes.length;
    while (i < len) {
      const b0 = bytes[i++];
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
      } else if ((b0 & 0xe0) === 0xc0 && i < len) {
        out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
      } else if ((b0 & 0xf0) === 0xe0 && i + 1 < len) {
        out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
      } else if ((b0 & 0xf8) === 0xf0 && i + 2 < len) {
        const cp = (((b0 & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)) - 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      }
    }
    return out;
  }

  // 所有 YouTube 官方「赞助商广告」卡片必带的广告曝光/点击或容器特征字节串
  const AD_PATTERNS = [
    asciiBytes("/pagead/"),
    asciiBytes("pagead2.googlesyndication.com"),
    asciiBytes("googleads.g.doubleclick.net"),
    asciiBytes("www.googleadservices.com"),
    asciiBytes("ad.doubleclick.net"),
    asciiBytes("engagement-panel-ads"),
    asciiBytes("inline_injection_entrypoint_layout.eml"),
    asciiBytes("full_width_square_image_layout.eml"),
    asciiBytes("landscape_image_wide_button_layout.eml"),
    asciiBytes("text_image_button_layout.eml"),
    asciiBytes("text_image_button_group_layout.eml"),
    asciiBytes("brand_video_singleton"),
    asciiBytes("brand_video_shelf"),
    asciiBytes("statement_banner"),
    asciiBytes("in_feed_ad"),
    asciiBytes("promoted_sparkles"),
    asciiBytes("search_pyv"),
    asciiBytes("ad_slot"),
    asciiBytes("ad_badge"),
  ];

  const FEED_AD_PATTERNS = AD_PATTERNS.concat([
    "feed_ad_metadata.eml",
    "feed_ad_extension_carousel.eml",
    "carousel_ad_card_",
    "ad_tile_carousel.eml",
  ].map(asciiBytes));

  function encodeVarint(num) {
    const out = [];
    let n = num;
    while (n >= 0x80) {
      out.push((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    out.push(n & 0x7f);
    return out;
  }

  // 直接广告槽渲染器的 Protobuf Tag 字节序列（即使不含明文 pagead 字符串也能精确命中）
  const AD_TAG_PATTERNS = [
    424701016, // adSlotRenderer
    84813246,  // adPlacementRenderer
    156112846, // promotedSparklesWebRenderer
    53006019,  // compactPromotedVideoRenderer
    62887855,  // promotedVideoRenderer
    65929205,  // compactPromotedItemRenderer
    92750105,  // searchPyvRenderer
  ].map((fn) => Uint8Array.from(encodeVarint(fn * 8 + 2)));

  function indexOfBytes(buf, start, end, pat) {
    const pLen = pat.length;
    const limit = end - pLen;
    if (limit < start) return -1;
    const first = pat[0];
    for (let i = start; i <= limit; i++) {
      if (buf[i] !== first) continue;
      let j = 1;
      while (j < pLen && buf[i + j] === pat[j]) j++;
      if (j === pLen) return i;
    }
    return -1;
  }

  function hasAnyAdMarker(buf, start, end, patterns = AD_PATTERNS) {
    for (let i = 0; i < AD_TAG_PATTERNS.length; i++) {
      if (indexOfBytes(buf, start, end, AD_TAG_PATTERNS[i]) !== -1) return true;
    }
    for (let i = 0; i < patterns.length; i++) {
      if (indexOfBytes(buf, start, end, patterns[i]) !== -1) return true;
    }
    return false;
  }

  // ==================== 轻量无损 Protobuf 线格式读写器 ====================

  // 读取变长整数（支持超过 32 位的字段号如 424701016），返回 [lo32, hi32, nextPos] 或 null
  function readVarint(buf, pos, end) {
    let lo = 0;
    let hi = 0;
    let i = 0;
    while (pos < end && i < 4) {
      const b = buf[pos++];
      lo |= (b & 0x7f) << (i * 7);
      if ((b & 0x80) === 0) return [lo >>> 0, 0, pos];
      i++;
    }
    if (pos < end) {
      const b = buf[pos++];
      lo |= (b & 0x0f) << 28;
      hi = (b & 0x70) >> 4;
      if ((b & 0x80) === 0) return [lo >>> 0, hi >>> 0, pos];
    }
    let shift = 3;
    while (pos < end && shift < 32) {
      const b = buf[pos++];
      hi |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return [lo >>> 0, hi >>> 0, pos];
      shift += 7;
    }
    return null;
  }

  // 解析一层 Protobuf 字段列表；若字节段不是合法的完整 Protobuf 消息则返回 null
  function parseProtoFields(buf, start, end) {
    const fields = [];
    let pos = start;
    while (pos < end) {
      const tagStart = pos;
      const v = readVarint(buf, pos, end);
      if (!v) return null;
      const [lo, hi, afterTag] = v;
      const wireType = lo & 7;
      const fieldNo = (lo >>> 3) + (hi & 0x1fffffff) * 536870912;
      if (fieldNo <= 0) return null;
      pos = afterTag;
      let valStart = pos;
      let valEnd = pos;
      if (wireType === 0) {
        const vv = readVarint(buf, pos, end);
        if (!vv) return null;
        pos = vv[2];
        valEnd = pos;
      } else if (wireType === 1) {
        if (pos + 8 > end) return null;
        pos += 8;
        valEnd = pos;
      } else if (wireType === 2) {
        const lv = readVarint(buf, pos, end);
        if (!lv || lv[1] !== 0) return null;
        const len = lv[0];
        valStart = lv[2];
        if (valStart + len > end) return null;
        pos = valStart + len;
        valEnd = pos;
      } else if (wireType === 5) {
        if (pos + 4 > end) return null;
        pos += 4;
        valEnd = pos;
      } else {
        // wireType 3, 4, 6, 7 在现代 YouTube Protobuf 中不出现，判定为普通字符串/原始字节而非消息
        return null;
      }
      fields.push({ fieldNo, wireType, tagStart, valStart, valEnd });
    }
    return fields;
  }

  function buildLengthDelimitedField(tagRawBytes, payloadBytes) {
    const lenBytes = encodeVarint(payloadBytes.length);
    const out = new Uint8Array(tagRawBytes.length + lenBytes.length + payloadBytes.length);
    out.set(tagRawBytes, 0);
    out.set(lenBytes, tagRawBytes.length);
    out.set(payloadBytes, tagRawBytes.length + lenBytes.length);
    return out;
  }

  function concatChunks(chunks) {
    let total = 0;
    for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  // ==================== iOS YouTube App Protobuf 过滤逻辑 ====================

  // 单卡片 / 单面板级渲染器字段号：一旦这些节点内部命中广告特征，整张卡片直接移除
  const CARD_RENDERER_FIELDS = new Set([
    424701016, // adSlotRenderer
    84813246,  // adPlacementRenderer
    153515154, // elementRenderer (Litho 信息流/搜索/播放页下方卡片)
    172660663, // newElement / videoRendererContent
    50177878,  // richItemRenderer
    138681066, // engagementPanelSectionListRenderer (播放页下方赞助商抽屉面板)
    156112846, // promotedSparklesWebRenderer
    53006019,  // compactPromotedVideoRenderer
    62887855,  // promotedVideoRenderer
    65929205,  // compactPromotedItemRenderer
    92750105,  // searchPyvRenderer
    65084560,  // mastheadAdRenderer
    96820355,  // statementBannerRenderer
  ]);

  // 无损递归清理 browse / next / search 消息树中的赞助商广告卡片
  function stripFeedProtoAds(buf, start, end, depth, isItemSection = false) {
    if (depth > 24 || !hasAnyAdMarker(buf, start, end, FEED_AD_PATTERNS)) {
      return null; // null 表示此子树完全不含广告特征，原样保留零修改
    }
    const fields = parseProtoFields(buf, start, end);
    if (!fields || fields.length === 0) return null;

    let changed = false;
    let droppedCardHere = false;
    const keptChunks = [];

    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];

      if (f.wireType !== 2) {
        keptChunks.push(buf.subarray(f.tagStart, f.valEnd));
        continue;
      }

      // 直接是广告槽渲染器 -> 无条件移除
      if (f.fieldNo === 424701016 || f.fieldNo === 84813246 || f.fieldNo === 156112846 ||
          f.fieldNo === 53006019 || f.fieldNo === 62887855 || f.fieldNo === 65929205 || f.fieldNo === 92750105) {
        changed = true;
        droppedCardHere = true;
        continue;
      }

      // 子节点不含任何广告字节 -> O(1) 原样拷贝，绝不触碰正常视频与普通字符串
      if (!hasAnyAdMarker(buf, f.valStart, f.valEnd, FEED_AD_PATTERNS)) {
        keptChunks.push(buf.subarray(f.tagStart, f.valEnd));
        continue;
      }

      // 单张卡片级渲染器（如 elementRenderer 153515154 / engagementPanel 138681066）且含广告特征 -> 整卡丢弃
      if (CARD_RENDERER_FIELDS.has(f.fieldNo)) {
        if (f.fieldNo === 50177878) {
          const inner = stripFeedProtoAds(buf, f.valStart, f.valEnd, depth + 1);
          if (inner !== null) {
            changed = true;
            const rem = parseProtoFields(inner, 0, inner.length);
            if (rem && rem.some((x) => x.fieldNo === 1 && x.wireType === 2)) {
              const tagLenBytes = readVarint(buf, f.tagStart, f.valStart);
              const tagBytes = buf.subarray(f.tagStart, tagLenBytes[2]);
              keptChunks.push(buildLengthDelimitedField(tagBytes, inner));
            } else {
              droppedCardHere = true;
            }
            continue;
          }
        }
        changed = true;
        droppedCardHere = true;
        continue;
      }

      // 容器节点（如 sectionListRenderer / itemSectionRenderer / continuationItems 等）：递归进入清理
      const isChildItemSection = f.fieldNo === 50195462;
      const updatedPayload = stripFeedProtoAds(buf, f.valStart, f.valEnd, depth + 1, isChildItemSection);
      if (updatedPayload === null) {
        keptChunks.push(buf.subarray(f.tagStart, f.valEnd));
        continue;
      }

      changed = true;
      if (updatedPayload.length === 0) {
        droppedCardHere = true;
        continue;
      }

      // 若是 itemSectionRenderer (50195462)，其所有推荐/广告项都在 field 1，删空后移除空分区防留白线
      if (isChildItemSection) {
        const rem = parseProtoFields(updatedPayload, 0, updatedPayload.length);
        if (rem && !rem.some((x) => x.fieldNo === 1 && x.wireType === 2)) {
          droppedCardHere = true;
          continue;
        }
      }

      const tagVarint = readVarint(buf, f.tagStart, f.valStart);
      const tagBytes = buf.subarray(f.tagStart, tagVarint[2]);
      keptChunks.push(buildLengthDelimitedField(tagBytes, updatedPayload));
    }

    if (!changed) return null;
    const result = concatChunks(keptChunks);
    // 若外层单卡包装器删掉广告卡片后只剩极短的 trackingParams 等元数据（< 96 字节），连同空壳一起丢弃
    if (!isItemSection && droppedCardHere && depth >= 2 && result.length < 96) {
      const rem = parseProtoFields(result, 0, result.length);
      if (!rem || rem.every((x) => x.fieldNo < 100)) {
        return new Uint8Array(0);
      }
    }
    return result;
  }

  // 清理 Player Protobuf 消息：删除 adPlacements(7)、playerAds(15)、adBreakHeartbeatParams(65)、adSlots(68)
  function stripPlayerProtoAds(buf, start, end) {
    const fields = parseProtoFields(buf, start, end);
    if (!fields) return null;
    let changed = false;
    const kept = [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.fieldNo === 7 || f.fieldNo === 15 || f.fieldNo === 65 || f.fieldNo === 68) {
        changed = true;
        continue;
      }
      // playbackTracking (field 9) -> 移除 pageadViewthroughconversion (field 18)
      if (f.fieldNo === 9 && f.wireType === 2) {
        const sub = parseProtoFields(buf, f.valStart, f.valEnd);
        if (sub && sub.some((x) => x.fieldNo === 18)) {
          changed = true;
          const subKept = sub.filter((x) => x.fieldNo !== 18).map((x) => buf.subarray(x.tagStart, x.valEnd));
          const tagVarint = readVarint(buf, f.tagStart, f.valStart);
          kept.push(buildLengthDelimitedField(buf.subarray(f.tagStart, tagVarint[2]), concatChunks(subKept)));
          continue;
        }
      }
      kept.push(buf.subarray(f.tagStart, f.valEnd));
    }
    return changed ? concatChunks(kept) : null;
  }

  // 清理 get_watch Protobuf 消息：contents(1) -> player(2) + next(3)
  function stripGetWatchProtoAds(buf, start, end) {
    const fields = parseProtoFields(buf, start, end);
    if (!fields) return null;
    let changed = false;
    const kept = [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.fieldNo === 1 && f.wireType === 2) {
        const sub = parseProtoFields(buf, f.valStart, f.valEnd);
        if (sub) {
          let subChanged = false;
          const subKept = [];
          for (let j = 0; j < sub.length; j++) {
            const sf = sub[j];
            if (sf.fieldNo === 2 && sf.wireType === 2) {
              const p = stripPlayerProtoAds(buf, sf.valStart, sf.valEnd);
              if (p !== null) {
                subChanged = true;
                const tv = readVarint(buf, sf.tagStart, sf.valStart);
                subKept.push(buildLengthDelimitedField(buf.subarray(sf.tagStart, tv[2]), p));
                continue;
              }
            } else if (sf.fieldNo === 3 && sf.wireType === 2) {
              const n = stripFeedProtoAds(buf, sf.valStart, sf.valEnd, 0);
              if (n !== null) {
                subChanged = true;
                const tv = readVarint(buf, sf.tagStart, sf.valStart);
                subKept.push(buildLengthDelimitedField(buf.subarray(sf.tagStart, tv[2]), n));
                continue;
              }
            }
            subKept.push(buf.subarray(sf.tagStart, sf.valEnd));
          }
          if (subChanged) {
            changed = true;
            const tv = readVarint(buf, f.tagStart, f.valStart);
            kept.push(buildLengthDelimitedField(buf.subarray(f.tagStart, tv[2]), concatChunks(subKept)));
            continue;
          }
        }
      }
      kept.push(buf.subarray(f.tagStart, f.valEnd));
    }
    return changed ? concatChunks(kept) : null;
  }

  // 清理 Shorts (reel_watch_sequence) Protobuf 消息：entries(2) -> command(1) -> reelWatchEndpoint(139608561) -> adClientParams(16)
  function isShortsEntryAd(buf, start, end) {
    if (hasAnyAdMarker(buf, start, end)) return true;
    const fields = parseProtoFields(buf, start, end);
    if (!fields) return false;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.fieldNo === 1 && f.wireType === 2) {
        const cmd = parseProtoFields(buf, f.valStart, f.valEnd);
        if (!cmd) continue;
        for (let j = 0; j < cmd.length; j++) {
          const cf = cmd[j];
          if (cf.fieldNo === 139608561 && cf.wireType === 2) {
            const rw = parseProtoFields(buf, cf.valStart, cf.valEnd);
            if (rw && rw.some((x) => x.fieldNo === 16)) return true;
          }
        }
      }
    }
    return false;
  }

  function stripShortsProtoAds(buf, start, end) {
    const fields = parseProtoFields(buf, start, end);
    if (!fields) return null;
    let changed = false;
    const kept = [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.fieldNo === 2 && f.wireType === 2 && isShortsEntryAd(buf, f.valStart, f.valEnd)) {
        changed = true;
        continue;
      }
      kept.push(buf.subarray(f.tagStart, f.valEnd));
    }
    return changed ? concatChunks(kept) : null;
  }

  // ==================== 手机网页端 JSON 与首屏 HTML 过滤逻辑 ====================

  const JSON_AD_KEYS = [
    "adSlotRenderer",
    "adPlacementRenderer",
    "promotedSparklesWebRenderer",
    "promotedSparklesTextSearchRenderer",
    "promotedVideoRenderer",
    "compactPromotedVideoRenderer",
    "compactPromotedItemRenderer",
    "searchPyvRenderer",
    "inFeedAdLayoutRenderer",
    "displayAdRenderer",
    "statementBannerRenderer",
    "mastheadAdRenderer",
    "brandVideoSingletonRenderer",
    "brandVideoShelfRenderer",
  ];

  const WEB_LEAF_AD_RE = /\/pagead\/|googleads\.g\.doubleclick\.net|www\.googleadservices\.com|pagead2\.googlesyndication\.com|inline_injection_entrypoint_layout\.eml|engagement-panel-ads|promoted_sparkles|ad_slot/;

  function isJsonAdItem(item) {
    if (!item || typeof item !== "object") return false;
    for (let i = 0; i < JSON_AD_KEYS.length; i++) {
      if (JSON_AD_KEYS[i] in item) return true;
    }
    if (item.richItemRenderer && item.richItemRenderer.content && isJsonAdItem(item.richItemRenderer.content)) {
      return true;
    }
    if (item.engagementPanelSectionListRenderer &&
        item.engagementPanelSectionListRenderer.panelIdentifier === "engagement-panel-ads") {
      return true;
    }
    if (item.reelWatchEndpoint && item.reelWatchEndpoint.adClientParams) {
      return true;
    }
    // 2025-2026 移动端网页版 (m.youtube.com) 新版 Litho elementRenderer 赞助商卡片检测
    if (item.elementRenderer || item.adSlotRenderer) {
      try {
        if (WEB_LEAF_AD_RE.test(JSON.stringify(item))) return true;
      } catch (_) {}
    }
    return false;
  }

  function cleanYoutubeJson(node) {
    if (!node || typeof node !== "object") return false;
    let changed = false;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        const el = node[i];
        if (isJsonAdItem(el)) {
          node.splice(i, 1);
          changed = true;
          continue;
        }
        if (cleanYoutubeJson(el)) changed = true;
        // 若 itemSectionRenderer 的 contents 被清空，移除空分区避免留白分割线
        if (el && typeof el === "object" && el.itemSectionRenderer &&
            Array.isArray(el.itemSectionRenderer.contents) && el.itemSectionRenderer.contents.length === 0) {
          node.splice(i, 1);
          changed = true;
        }
      }
      return changed;
    }

    for (const k of ["adPlacements", "adSlots", "playerAds", "adBreakHeartbeatParams"]) {
      if (k in node) {
        delete node[k];
        changed = true;
      }
    }
    if (node.playbackTracking && "pageadViewthroughconversion" in node.playbackTracking) {
      delete node.playbackTracking.pageadViewthroughconversion;
      changed = true;
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) {
      const val = node[keys[i]];
      if (val && typeof val === "object" && cleanYoutubeJson(val)) {
        changed = true;
      }
    }
    return changed;
  }

  const WEB_HIDE_CSS = [
    "ytm-ad-slot-renderer",
    "ad-slot-renderer",
    "ytm-promoted-sparkles-web-renderer",
    "ytm-promoted-video-renderer",
    "ytm-companion-slot",
    "ytm-companion-ad-renderer",
    "ytm-statement-banner-renderer",
    "ytm-in-feed-ad-layout-renderer",
    "ytm-brand-video-singleton-renderer",
    "ytm-brand-video-shelf-renderer",
    'ytm-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    "ytm-item-section-renderer:has(ytm-ad-slot-renderer,ad-slot-renderer,ytm-promoted-sparkles-web-renderer,ytm-promoted-video-renderer,ytm-companion-slot)",
    "ytm-rich-item-renderer:has(ytm-ad-slot-renderer,ad-slot-renderer,ytm-promoted-sparkles-web-renderer)",
    "ytd-ad-slot-renderer",
    "ytd-in-feed-ad-layout-renderer",
    "ytd-promoted-sparkles-web-renderer",
    "ytd-promoted-sparkles-text-search-renderer",
    "ytd-display-ad-renderer",
    "ytd-statement-banner-renderer",
    'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    "ytd-rich-item-renderer:has(ytd-ad-slot-renderer,ytd-in-feed-ad-layout-renderer)",
    "#masthead-ad",
    "#player-ads",
    ".video-ads",
    ".ytp-ad-module",
    ".ytp-ad-overlay-container",
  ].join(",") + "{display:none!important}";

  const WEB_GUARD_JS = `(() => {
    const clean = (v) => {
      if (v && typeof v === "object") {
        delete v.adPlacements;
        delete v.adSlots;
        delete v.playerAds;
        delete v.adBreakHeartbeatParams;
      }
      return v;
    };
    let pr = window.ytInitialPlayerResponse;
    if (pr) clean(pr);
    try {
      Object.defineProperty(window, "ytInitialPlayerResponse", {
        configurable: true,
        get() { return pr; },
        set(v) { pr = clean(v); }
      });
    } catch (_) {}
    document.addEventListener("timeupdate", () => {
      const ad = document.querySelector(".ad-showing");
      const v = document.querySelector("video");
      if (ad && v) {
        v.muted = true;
        if (Number.isFinite(v.duration) && v.duration > 0) v.currentTime = v.duration;
      }
      document.querySelector(".ytp-ad-skip-button,.ytp-ad-skip-button-modern,.ytp-skip-ad-button")?.click();
    }, true);
  })();`;

  function decodeHexJsLiteral(raw) {
    return raw
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, u) => String.fromCharCode(parseInt(u, 16)))
      .replace(/\\'/g, "'")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }

  function encodeForSingleQuotedJs(jsonStr) {
    return jsonStr
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "\\'")
      .replace(/</g, "\\x3c")
      .replace(/>/g, "\\x3e");
  }

  function processMobileWebHtml(html) {
    let modified = false;

    // 1. 净化 m.youtube.com 首屏内联十六进制转义的 var ytInitialData = '\x7b...'
    html = html.replace(/(var\s+ytInitialData\s*=\s*')([^']+)(';)/, (full, p1, encoded, p3) => {
      try {
        const obj = JSON.parse(decodeHexJsLiteral(encoded));
        if (cleanYoutubeJson(obj)) {
          modified = true;
          return p1 + encodeForSingleQuotedJs(JSON.stringify(obj)) + p3;
        }
      } catch (_) {}
      return full;
    });

    // 2. 净化首屏十六进制转义的 var ytInitialPlayerResponse = '\x7b...'（m.youtube.com 播放页）
    html = html.replace(/(var\s+ytInitialPlayerResponse\s*=\s*')([^']+)(';)/, (full, p1, encoded, p3) => {
      try {
        const obj = JSON.parse(decodeHexJsLiteral(encoded));
        if (cleanYoutubeJson(obj)) {
          modified = true;
          return p1 + encodeForSingleQuotedJs(JSON.stringify(obj)) + p3;
        }
      } catch (_) {}
      return full;
    });

    // 3. 提取页面 CSP nonce，注入合法的防漏样式与贴片跳过守卫
    const headCloseIdx = html.indexOf("</head>");
    if (headCloseIdx !== -1) {
      const nonceMatch = html.slice(0, headCloseIdx).match(/nonce="([^"]+)"/);
      const nonceAttr = nonceMatch ? ` nonce="${nonceMatch[1]}"` : "";
      const inject = `<style${nonceAttr}>${WEB_HIDE_CSS}</style><script${nonceAttr}>${WEB_GUARD_JS}</script>`;
      html = html.slice(0, headCloseIdx) + inject + html.slice(headCloseIdx);
      modified = true;
    }

    return modified ? html : null;
  }

  // ==================== 入口分发 ====================

  function toUint8Array(body) {
    if (!body) return null;
    if (body instanceof Uint8Array) return body;
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    return null;
  }

  try {
    const rawBody = $response && $response.body;
    if (!rawBody) return $done({});

    // 分支 1：iOS YouTube 官方 App 二进制 Protobuf 接口 (youtubei.googleapis.com)
    if (url.includes("youtubei.googleapis.com/youtubei/v1/")) {
      const bytes = toUint8Array(rawBody);
      if (!bytes || bytes.length === 0) return $done({});

      let out = null;
      if (url.includes("/player")) {
        out = stripPlayerProtoAds(bytes, 0, bytes.length);
      } else if (url.includes("/get_watch")) {
        out = stripGetWatchProtoAds(bytes, 0, bytes.length);
      } else if (url.includes("/reel_watch_sequence")) {
        out = stripShortsProtoAds(bytes, 0, bytes.length);
      } else if (url.includes("/browse") || url.includes("/next") || url.includes("/search")) {
        out = stripFeedProtoAds(bytes, 0, bytes.length, 0);
      }

      if (out !== null) {
        return $done({ body: out });
      }
      return $done({});
    }

    // 分支 2：网页端 JSON 或 HTML 接口 (m.youtube.com / www.youtube.com)
    const text = typeof rawBody === "string" ? rawBody : utf8Decode(toUint8Array(rawBody));
    if (!text) return $done({});

    if (url.includes("/youtubei/v1/") || contentType.includes("json")) {
      const prefix = text.startsWith(")]}'\n") ? ")]}'\n" : "";
      const jsonBody = prefix ? text.slice(5) : text;
      const obj = JSON.parse(jsonBody);
      if (cleanYoutubeJson(obj)) {
        const resultText = prefix + JSON.stringify(obj);
        return $done({ body: typeof rawBody === "string" ? resultText : asciiBytes(resultText) });
      }
      return $done({});
    }

    if (contentType.includes("text/html") || text.includes("</head>")) {
      const updatedHtml = processMobileWebHtml(text);
      if (updatedHtml !== null) {
        return $done({ body: typeof rawBody === "string" ? updatedHtml : asciiBytes(updatedHtml) });
      }
    }
  } catch (err) {
    console.log("[YouTube净化] Error: " + String(err));
  }

  $done({});
})();
