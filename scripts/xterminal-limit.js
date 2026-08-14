"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const result = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith("--")) {
      result._.push(item);
      continue;
    }
    const name = item.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) {
      result[name] = true;
    } else {
      result[name] = next;
      i += 1;
    }
  }
  return result;
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// ASAR uses Chromium pickle framing around its JSON file table.

function parseAsar(buffer) {
  if (buffer.length < 16) fail("Invalid ASAR: file is too small.");

  const headerSize = buffer.readUInt32LE(4);
  if (headerSize < 8 || 8 + headerSize > buffer.length) {
    fail("Invalid ASAR header size.");
  }

  const headerBuffer = buffer.subarray(8, 8 + headerSize);
  const stringLength = headerBuffer.readUInt32LE(4);
  const jsonStart = 8;
  const jsonEnd = jsonStart + stringLength;
  if (jsonEnd > headerBuffer.length) fail("Invalid ASAR header string.");

  let header;
  try {
    header = JSON.parse(headerBuffer.subarray(jsonStart, jsonEnd).toString("utf8"));
  } catch (error) {
    fail(`Invalid ASAR header JSON: ${error.message}`);
  }

  return {
    buffer,
    header,
    headerSize,
    payloadOffset: 8 + headerSize,
  };
}

function getNode(asar, archivePath) {
  const parts = archivePath.replace(/\\/g, "/").split("/").filter(Boolean);
  let node = asar.header;
  for (const part of parts) {
    node = node.files && node.files[part];
    if (!node) fail(`ASAR entry was not found: ${archivePath}`);
  }
  return node;
}

function getFileInfo(asar, archivePath) {
  const node = getNode(asar, archivePath);
  if (node.files) fail(`ASAR entry is a directory: ${archivePath}`);
  if (node.unpacked) fail(`Required ASAR entry is unpacked: ${archivePath}`);

  const offset = Number(node.offset);
  const size = Number(node.size);
  const absoluteOffset = asar.payloadOffset + offset;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size)) {
    fail(`Invalid ASAR entry metadata: ${archivePath}`);
  }
  if (absoluteOffset < asar.payloadOffset || absoluteOffset + size > asar.buffer.length) {
    fail(`ASAR entry is outside the archive: ${archivePath}`);
  }
  return { archivePath, node, offset, size, absoluteOffset };
}

function readFile(asar, archivePath) {
  const info = getFileInfo(asar, archivePath);
  return asar.buffer.subarray(info.absoluteOffset, info.absoluteOffset + info.size);
}

function listFiles(node, base = "") {
  const output = [];
  if (!node || !node.files) return output;
  for (const [name, child] of Object.entries(node.files)) {
    const full = base ? `${base}/${name}` : name;
    if (child.files) output.push(...listFiles(child, full));
    else output.push(full);
  }
  return output;
}

function listPackedEntries(node, base = "", output = []) {
  if (!node || !node.files) return output;
  for (const [name, child] of Object.entries(node.files)) {
    const full = base ? `${base}/${name}` : name;
    if (child.files) {
      listPackedEntries(child, full, output);
    } else if (!child.unpacked && child.offset != null && child.size != null) {
      const offset = Number(child.offset);
      const size = Number(child.size);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size < 0) {
        fail(`Invalid packed entry metadata: ${full}`);
      }
      output.push({ archivePath: full, node: child, offset, size });
    }
  }
  return output;
}

function align4(value) {
  return Math.ceil(value / 4) * 4;
}

function serializeAsarHeader(header) {
  const json = Buffer.from(JSON.stringify(header), "utf8");
  const picklePayloadSize = align4(4 + json.length + 1);
  const headerBuffer = Buffer.alloc(4 + picklePayloadSize);
  headerBuffer.writeUInt32LE(picklePayloadSize, 0);
  headerBuffer.writeUInt32LE(json.length, 4);
  json.copy(headerBuffer, 8);

  const sizeBuffer = Buffer.alloc(8);
  sizeBuffer.writeUInt32LE(4, 0);
  sizeBuffer.writeUInt32LE(headerBuffer.length, 4);
  return Buffer.concat([sizeBuffer, headerBuffer]);
}

function createIntegrity(buffer, previousIntegrity) {
  const algorithm = previousIntegrity?.algorithm || "SHA256";
  if (algorithm.toUpperCase() !== "SHA256") {
    fail(`Unsupported ASAR integrity algorithm: ${algorithm}`);
  }
  const blockSize = Number(previousIntegrity?.blockSize) || 4 * 1024 * 1024;
  if (!Number.isSafeInteger(blockSize) || blockSize <= 0) {
    fail(`Invalid ASAR integrity block size: ${previousIntegrity?.blockSize}`);
  }
  const blocks = [];
  for (let offset = 0; offset < buffer.length; offset += blockSize) {
    blocks.push(sha256(buffer.subarray(offset, Math.min(offset + blockSize, buffer.length))));
  }
  return { algorithm: "SHA256", hash: sha256(buffer), blockSize, blocks };
}

function validatePackedLayout(asar) {
  const payloadSize = asar.buffer.length - asar.payloadOffset;
  const entries = listPackedEntries(asar.header).sort((left, right) => left.offset - right.offset);
  let previousEnd = 0;
  for (const entry of entries) {
    if (entry.offset < previousEnd && entry.size > 0) {
      fail(`Overlapping ASAR entries near: ${entry.archivePath}`);
    }
    if (entry.offset + entry.size > payloadSize) {
      fail(`ASAR entry exceeds payload: ${entry.archivePath}`);
    }
    previousEnd = Math.max(previousEnd, entry.offset + entry.size);
  }
}

function rebuildAsarWithReplacement(sourceAsar, archivePath, replacement) {
  const sourceInfo = getFileInfo(sourceAsar, archivePath);
  const oldStart = sourceInfo.offset;
  const oldEnd = sourceInfo.offset + sourceInfo.size;
  const delta = replacement.length - sourceInfo.size;
  const header = JSON.parse(JSON.stringify(sourceAsar.header));
  const targetNode = getNode({ header }, archivePath);

  for (const entry of listPackedEntries(header)) {
    if (entry.archivePath === archivePath) continue;
    if (entry.offset >= oldEnd) {
      entry.node.offset = String(entry.offset + delta);
    } else if (entry.size > 0 && entry.offset < oldEnd && entry.offset + entry.size > oldStart) {
      fail(`Replacement overlaps another ASAR entry: ${entry.archivePath}`);
    }
  }

  targetNode.size = replacement.length;
  targetNode.integrity = createIntegrity(replacement, targetNode.integrity);

  const oldPayload = sourceAsar.buffer.subarray(sourceAsar.payloadOffset);
  const newHeader = serializeAsarHeader(header);
  const newPayload = Buffer.concat([
    oldPayload.subarray(0, oldStart),
    replacement,
    oldPayload.subarray(oldEnd),
  ]);
  const candidate = Buffer.concat([newHeader, newPayload]);
  const rebuiltAsar = parseAsar(candidate);
  validatePackedLayout(rebuiltAsar);

  const rebuiltInfo = getFileInfo(rebuiltAsar, archivePath);
  const rebuiltAsset = readFile(rebuiltAsar, archivePath);
  if (!rebuiltAsset.equals(replacement)) fail("Rebuilt ASAR asset does not match replacement.");
  if (rebuiltInfo.node.integrity?.hash !== sha256(replacement)) {
    fail("Rebuilt ASAR integrity hash is invalid.");
  }
  return {
    candidate,
    rebuiltAsar,
    oldHeaderBytes: sourceAsar.payloadOffset,
    newHeaderBytes: rebuiltAsar.payloadOffset,
    payloadDeltaBytes: delta,
    rebuiltAssetInfo: rebuiltInfo,
  };
}

function findSshAsset(asar) {
  const files = listFiles(asar.header);
  const matches = files.filter((file) =>
    /^dist\/render\/assets\/feature-session-ssh-[^/]+\.js$/i.test(file),
  );
  if (matches.length !== 1) {
    fail(`SSH feature asset was not found uniquely (matches: ${matches.length}).`);
  }
  return matches[0];
}

function extractPublicKey(mainText) {
  const marker = "45,45,45,45,45,66,69,71,73,78,32,82,83,65";
  const markerAt = mainText.indexOf(marker);
  if (markerAt < 0) fail("Embedded RSA public key marker was not found.");

  const start = mainText.lastIndexOf("[", markerAt);
  const end = mainText.indexOf("]", markerAt);
  if (start < 0 || end < 0) fail("Embedded RSA public key array is invalid.");

  let bytes;
  try {
    bytes = JSON.parse(mainText.slice(start, end + 1));
  } catch (error) {
    fail(`Embedded RSA public key array could not be parsed: ${error.message}`);
  }

  const pem = Buffer.from(bytes).toString("utf8");
  if (!pem.includes("BEGIN RSA PUBLIC KEY")) {
    fail("Embedded RSA public key has an unexpected format.");
  }
  return crypto.createPublicKey(pem);
}

function recoverCryptoMaterial(asar) {
  const mainText = readFile(asar, "dist/main/index.js").toString("utf8");
  const publicKey = extractPublicKey(mainText);
  const encryptedKey = readFile(asar, "dist/render/assets/favicon-test.png");
  const encryptedIv = readFile(asar, "dist/render/assets/favicon-release.png");
  const key = crypto.publicDecrypt(publicKey, encryptedKey);
  const iv = crypto.publicDecrypt(publicKey, encryptedIv);

  if (key.length !== 32 || iv.length !== 16) {
    fail(`Unexpected AES material size: key=${key.length}, iv=${iv.length}.`);
  }
  return { key, iv };
}

function decryptAsset(encrypted, key, iv) {
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

function encryptAsset(clear, key, iv) {
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([cipher.update(clear), cipher.final()]);
}

const LIMIT_PATTERN =
  /(this\.connectionList\.filter\(\s*([A-Za-z_$][\w$]*)\s*=>\s*([A-Za-z_$][\w$]*)\.includes\(\s*\2\.type\s*\)\s*\)\.length\s*<\s*)(\d+)/g;

function detectLimit(clearText) {
  const matches = Array.from(clearText.matchAll(LIMIT_PATTERN));
  if (matches.length !== 1) {
    fail(`Connection limit check signature was not found uniquely (matches: ${matches.length}).`);
  }
  const value = Number(matches[0][4]);
  if (!Number.isInteger(value) || value < 1 || value > 9999) {
    fail(`Detected connection limit is invalid: ${matches[0][4]}`);
  }
  return value;
}

function replaceOnce(text, from, to, required) {
  const count = text.split(from).length - 1;
  if (count > 1) fail(`Text replacement is ambiguous: ${from}`);
  if (required && count !== 1) fail(`Required text was not found: ${from}`);
  return { text: count === 1 ? text.replace(from, to) : text, count };
}

function patchClearText(clearText, currentLimit, targetLimit) {
  let logicCount = 0;
  clearText = clearText.replace(LIMIT_PATTERN, (whole, prefix, param, collection, value) => {
    logicCount += 1;
    if (Number(value) !== currentLimit) {
      fail(`Connection limit changed during patching: ${value}`);
    }
    return `${prefix}${targetLimit}`;
  });
  if (logicCount !== 1) fail(`Expected one logic replacement, got ${logicCount}.`);

  const messages = [
    [
      `\u514d\u8d39\u7248\u652f\u6301\u540c\u65f6\u5728\u7ebf ${currentLimit} \u4e2a\u8fde\u63a5`,
      `\u514d\u8d39\u7248\u652f\u6301\u540c\u65f6\u5728\u7ebf ${targetLimit} \u4e2a\u8fde\u63a5`,
    ],
    [
      `\u514d\u8d39\u7248\u6700\u591a\u652f\u6301 ${currentLimit} \u4e2a\u540c\u65f6\u5728\u7ebf\u8fde\u63a5`,
      `\u514d\u8d39\u7248\u6700\u591a\u652f\u6301 ${targetLimit} \u4e2a\u540c\u65f6\u5728\u7ebf\u8fde\u63a5`,
    ],
  ];

  const messageReplacementCounts = [];
  for (const [from, to] of messages) {
    const replaced = replaceOnce(clearText, from, to, false);
    clearText = replaced.text;
    messageReplacementCounts.push(replaced.count);
  }
  return { clearText, logicCount, messageReplacementCounts };
}

function loadArchive(asarPath) {
  if (!fs.existsSync(asarPath)) fail(`app.asar was not found: ${asarPath}`);
  const buffer = fs.readFileSync(asarPath);
  const asar = parseAsar(buffer);
  const packageJson = JSON.parse(readFile(asar, "package.json").toString("utf8"));
  const assetPath = findSshAsset(asar);
  const assetInfo = getFileInfo(asar, assetPath);
  const encryptedAsset = readFile(asar, assetPath);
  const { key, iv } = recoverCryptoMaterial(asar);
  const clearAsset = decryptAsset(encryptedAsset, key, iv);
  const clearText = clearAsset.toString("utf8");
  const currentLimit = detectLimit(clearText);
  return {
    asar,
    packageJson,
    assetPath,
    assetInfo,
    encryptedAsset,
    key,
    iv,
    clearAsset,
    clearText,
    currentLimit,
  };
}

function inspect(asarPath) {
  const state = loadArchive(asarPath);
  return {
    asarPath: path.resolve(asarPath),
    version: state.packageJson.version || null,
    sshAsset: state.assetPath,
    currentLimit: state.currentLimit,
    encryptedAssetBytes: state.encryptedAsset.length,
    asarSha256: sha256(state.asar.buffer),
  };
}

function prepare(asarPath, targetLimit, outputDir, dryRun) {
  if (!Number.isInteger(targetLimit) || targetLimit < 1 || targetLimit > 9999) {
    fail("Target limit must be an integer from 1 to 9999.");
  }

  const state = loadArchive(asarPath);
  if (state.currentLimit === targetLimit) {
    fail(`The installed connection limit is already ${targetLimit}.`);
  }

  const patched = patchClearText(state.clearText, state.currentLimit, targetLimit);
  const patchedClear = Buffer.from(patched.clearText, "utf8");
  const patchedEncrypted = encryptAsset(patchedClear, state.key, state.iv);
  const rebuilt = rebuildAsarWithReplacement(state.asar, state.assetPath, patchedEncrypted);
  const candidate = rebuilt.candidate;
  const verificationAsar = rebuilt.rebuiltAsar;
  const verificationCipher = readFile(verificationAsar, state.assetPath);
  const verificationClear = decryptAsset(verificationCipher, state.key, state.iv).toString("utf8");
  const verifiedLimit = detectLimit(verificationClear);
  if (verifiedLimit !== targetLimit) {
    fail(`Candidate verification failed: expected ${targetLimit}, got ${verifiedLimit}.`);
  }

  const manifest = {
    formatVersion: 2,
    generatedAt: new Date().toISOString(),
    xterminalVersion: state.packageJson.version || null,
    sourceAsarPath: path.resolve(asarPath),
    sshAsset: state.assetPath,
    assetAbsoluteOffsetBefore: state.assetInfo.absoluteOffset,
    assetAbsoluteOffsetAfter: rebuilt.rebuiltAssetInfo.absoluteOffset,
    currentLimit: state.currentLimit,
    targetLimit,
    clearAssetBytesBefore: state.clearAsset.length,
    clearAssetBytesAfter: patchedClear.length,
    encryptedAssetBytesBefore: state.encryptedAsset.length,
    encryptedAssetBytesAfter: patchedEncrypted.length,
    encryptedAssetDeltaBytes: patchedEncrypted.length - state.encryptedAsset.length,
    asarHeaderBytesBefore: rebuilt.oldHeaderBytes,
    asarHeaderBytesAfter: rebuilt.newHeaderBytes,
    asarPayloadDeltaBytes: rebuilt.payloadDeltaBytes,
    archiveRebuilt: true,
    messageReplacementCounts: patched.messageReplacementCounts,
    sourceAsarSha256: sha256(state.asar.buffer),
    candidateAsarSha256: sha256(candidate),
    dryRun: Boolean(dryRun),
  };

  if (!dryRun) {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, "app.asar"), candidate);
    fs.writeFileSync(
      path.join(outputDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
  }
  return manifest;
}

function usage() {
  console.log(`Usage:
  node xterminal-limit.js inspect --asar PATH
  node xterminal-limit.js prepare --asar PATH --limit N --out DIR [--dry-run]
`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];
  if (!command || args.help) {
    usage();
    return;
  }
  if (!args.asar || typeof args.asar !== "string") fail("--asar PATH is required.");

  if (command === "inspect") {
    console.log(JSON.stringify(inspect(args.asar), null, 2));
    return;
  }
  if (command === "prepare") {
    const targetLimit = Number(args.limit);
    const outputDir = args.out ? path.resolve(args.out) : path.resolve("output");
    console.log(
      JSON.stringify(prepare(args.asar, targetLimit, outputDir, Boolean(args["dry-run"])), null, 2),
    );
    return;
  }
  fail(`Unknown command: ${command}`);
}

try {
  main();
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
}
