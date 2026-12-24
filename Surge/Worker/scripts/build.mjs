import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workerRoot = path.resolve(__dirname, "..");
const templatePath = path.resolve(workerRoot, "../Configs/Surge-Family.conf");
const generatedPath = path.resolve(workerRoot, "src/template.generated.js");

const REQUIRED_SECTIONS = [
  "[General]",
  "[Proxy]",
  "[Proxy Group]",
  "[Rule]",
  "[URL Rewrite]",
  "[MITM]",
];

const EXPECTED_PLACEHOLDERS = {
  SURGE_API_PASSWORD: 2,
  US_RESIDENTIAL_HOST: 1,
  US_RESIDENTIAL_PORT: 1,
  US_RESIDENTIAL_USER: 1,
  US_RESIDENTIAL_PASS: 1,
  ALIYUN_VPN_IP: 3,
  ALIYUN_VPN_PORT: 1,
  ALIYUN_VPN_PSK: 1,
  ALIYUN_ECS_TEST_IP: 1,
  ALIYUN_ECS_ASR_IP: 1,
  ALIYUN_ECS_APP_IP: 1,
  SUB_PRIMARY: 1,
  SUB_BACKUP: 1,
  SUB_DISASTER: 1,
  FALLBACK_NODES: 1,
  CA_PASSPHRASE: 1,
  CA_P12: 1,
};

function fail(message) {
  console.error(`[validate-surge] ERROR: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(templatePath)) {
  fail(`Template file not found: ${templatePath}`);
}

const content = fs.readFileSync(templatePath, "utf8");

// 1. Ensure template does not hardcode #!MANAGED-CONFIG (Worker injects it dynamically).
if (/^#!MANAGED-CONFIG/m.test(content)) {
  fail("Template must not contain #!MANAGED-CONFIG; Worker injects it dynamically.");
}

// 2. Ensure all required Surge INI sections exist.
for (const section of REQUIRED_SECTIONS) {
  const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`^${escaped}$`, "m").test(content)) {
    fail(`Missing required section: ${section}`);
  }
}

// 3. Verify exact placeholder counts.
for (const [name, expectedCount] of Object.entries(EXPECTED_PLACEHOLDERS)) {
  const marker = `{{${name}}}`;
  const count = content.split(marker).length - 1;
  if (count !== expectedCount) {
    fail(`Placeholder ${marker} expected ${expectedCount} time(s), found ${count}`);
  }
}

// 4. Reject unknown {{...}} placeholders.
const foundMarkers = [...new Set(content.match(/\{\{[A-Z0-9_]+\}\}/g) || [])];
for (const marker of foundMarkers) {
  const name = marker.slice(2, -2);
  if (!(name in EXPECTED_PLACEHOLDERS)) {
    fail(`Unknown placeholder found in template: ${marker}`);
  }
}

// 5. Guard against accidental secret leaks and DNS-leak rule regressions.
const lines = content.split(/\r?\n/);
let currentSection = "";
for (let i = 0; i < lines.length; i++) {
  const line = lines[i].trim();
  if (!line || line.startsWith("#")) continue;
  if (/^\[.+\]$/.test(line)) {
    currentSection = line;
    continue;
  }

  if (currentSection === "[Proxy]" && /=\s*trojan,/i.test(line)) {
    fail("Do not commit private fallback nodes. Use the FALLBACK_NODES secret.");
  }
  if (/^ca-p12\s*=/.test(line) && line !== "ca-p12 = {{CA_P12}}") {
    fail("Potential secret leak detected (hardcoded ca-p12).");
  }
  if (/^ca-passphrase\s*=/.test(line) && line !== "ca-passphrase = {{CA_PASSPHRASE}}") {
    fail("Potential secret leak detected (hardcoded ca-passphrase).");
  }
  if (/^(?:external-controller-access|http-api)\s*=/.test(line) && !/=\s*\{\{SURGE_API_PASSWORD\}\}@/.test(line)) {
    fail("Potential secret leak detected (hardcoded Surge API password).");
  }
  if (/^US-Residential\s*=/.test(line) && !/^US-Residential\s*=\s*socks5,\s*\{\{US_RESIDENTIAL_HOST\}\},\s*\{\{US_RESIDENTIAL_PORT\}\},\s*username=\{\{US_RESIDENTIAL_USER\}\},\s*password=\{\{US_RESIDENTIAL_PASS\}\},/.test(line)) {
    fail("Potential secret leak detected (hardcoded US-Residential credentials).");
  }
  if (/^AliCloud-VPN\s*=/.test(line) && !/^AliCloud-VPN\s*=\s*ss,\s*\{\{ALIYUN_VPN_IP\}\},\s*\{\{ALIYUN_VPN_PORT\}\},\s*encrypt-method=2022-blake3-aes-256-gcm,\s*password=\{\{ALIYUN_VPN_PSK\}\},/.test(line)) {
    fail("Potential secret leak detected (hardcoded Aliyun VPN credentials).");
  }
  if (/^(?:主力机场订阅|备用机场订阅|容灾机场订阅)\s*=/.test(line) && !/policy-path=\{\{SUB_(?:PRIMARY|BACKUP|DISASTER)\}\}/.test(line)) {
    fail("Potential secret leak detected (hardcoded subscription policy-path).");
  }
  if (/^IP-CIDR,\s*\d+\.\d+\.\d+\.\d+\/\d+,\s*AliCloud\b/.test(line)) {
    fail("Potential secret leak detected (hardcoded Aliyun server IP).");
  }

  // Enforce no-resolve on all IP/GEOIP/RULE-SET rules (including inner sub-rules of AND/OR/NOT) to prevent DNS leaks.
  if (currentSection === "[Rule]") {
    if (/^(?:IP-CIDR|IP-CIDR6|IP-ASN|GEOIP|RULE-SET),/.test(line) && !/(?:^|,)no-resolve(?:,|$)/.test(line)) {
      fail(`DNS leak risk at line ${i + 1}: IP/GEOIP/RULE-SET rule missing no-resolve -> ${line}`);
    }
    if (/^(?:AND|OR|NOT),/.test(line)) {
      const subRules = line.match(/\((?:IP-CIDR|IP-CIDR6|IP-ASN|GEOIP),[^)]+\)/g) || [];
      for (const sub of subRules) {
        if (!/,\s*no-resolve\)$/.test(sub)) {
          fail(`DNS leak risk at line ${i + 1}: logical sub-rule ${sub} must place no-resolve inside its inner parentheses!`);
        }
      }
    }
  }
}

const generatedSource = `// Auto-generated by scripts/build.mjs from Surge/Configs/Surge-Family.conf\nexport const SURGE_TEMPLATE = ${JSON.stringify(content)};\n`;
fs.writeFileSync(generatedPath, generatedSource, "utf8");
console.log(`[validate-surge] OK: validated ${path.basename(templatePath)} and generated src/template.generated.js`);
