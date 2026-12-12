// 用 Node 原生 WebAssembly 按宿主（wasm/runtime.rs 的 execute）方式跑一遍握手。
// 这不是替代 cargo 测试，而是「本机没有 Rust 工具链」时的等价执行证据。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// 从 zip 里取 plugin.wasm（只认 STORED，和构建脚本一致）
function wasmFromZip(path) {
  const bytes = readFileSync(path);
  let at = -1;
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { at = i; break; }
  }
  if (at < 0) throw new Error('不是 zip');
  const count = bytes.readUInt16LE(at + 10);
  let walk = bytes.readUInt32LE(at + 16);
  for (let n = 0; n < count; n += 1) {
    if (bytes.readUInt32LE(walk) !== 0x02014b50) throw new Error('中央目录损坏');
    const method = bytes.readUInt16LE(walk + 10);
    const size = bytes.readUInt32LE(walk + 20);
    const nameLen = bytes.readUInt16LE(walk + 28);
    const extraLen = bytes.readUInt16LE(walk + 30);
    const commentLen = bytes.readUInt16LE(walk + 32);
    const localAt = bytes.readUInt32LE(walk + 42);
    const name = bytes.subarray(walk + 46, walk + 46 + nameLen).toString('utf8');
    if (name === 'plugin.wasm') {
      const localNameLen = bytes.readUInt16LE(localAt + 26);
      const localExtra = bytes.readUInt16LE(localAt + 28);
      const start = localAt + 30 + localNameLen + localExtra;
      const body = bytes.subarray(start, start + size);
      return method === 0 ? body : inflateRawSync(body);
    }
    walk += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('zip 里没有 plugin.wasm');
}

const zipPath = join(here, 'packs', 'example-echo-live-0.1.0.zip');
const wasm = wasmFromZip(zipPath);
console.log(`plugin.wasm ${wasm.length} 字节`);

const { instance } = await WebAssembly.instantiate(wasm, {});

// ① 导出面：runtime.rs 行 589/601/602/603 找的就是这四条
const abi = instance.exports.a2a_abi_version();
console.log(`a2a_abi_version() = ${abi} ${abi === 1 ? 'OK（ABI=1）' : 'FAIL'}`);

const memory = instance.exports.memory;
console.log(`memory 导出 = ${memory instanceof WebAssembly.Memory ? 'OK' : 'FAIL'}，初始 ${memory.buffer.byteLength} 字节`);

// ② 按宿主顺序：alloc(len) → 写入信封 → call(ptr,len) → 解 (len<<32)|ptr
function invoke(method, params) {
  const envelope = JSON.stringify({ method, params });
  const bytes = Buffer.from(envelope, 'utf8');
  const pointer = instance.exports.a2a_alloc(bytes.length);
  if (pointer < 0) throw new Error('a2a_alloc 返回负值');
  new Uint8Array(memory.buffer).set(bytes, pointer);
  const packed = instance.exports.a2a_call(pointer, bytes.length);
  const outPtr = Number(BigInt.asUintN(64, packed) & 0xffffffffn);
  const outLen = Number(BigInt.asUintN(64, packed) >> 32n);
  const out = Buffer.from(new Uint8Array(memory.buffer, outPtr, outLen)).toString('utf8');
  return JSON.parse(out);
}

// INIT 信封带的是宿主 contract()（真实握手时约 2~3 KB），这里用等体积填充模拟
const contract = { abi: 1, capabilities: new Array(180).fill('chat.stream.v1'), limits: { messageBytes: 134217728 } };
const init = invoke('init', contract);
const provider = init.result?.[0];
console.log(`init → ${JSON.stringify(init)}`);
console.log(`  身份 ${provider?.id} / chat=${provider?.capabilities?.chat} ` +
  `${provider?.id === 'echo-live' && provider?.capabilities?.chat === false ? 'OK' : 'FAIL'}`);

const ping = invoke('ping', {});
console.log(`ping → ${JSON.stringify(ping)} ${JSON.stringify(ping) === '{"result":null}' ? 'OK' : 'FAIL'}`);

const other = invoke('chat', { model: 'x' });
console.log(`chat → ${JSON.stringify(other)} ${other.error ? 'OK（明确的协议错误）' : 'FAIL'}`);

// ③ 大信封：放不进第一页时必须 memory.grow，且指针不变
const big = { abi: 1, pad: 'x'.repeat(200_000) };
const grown = invoke('init', big);
console.log(`200KB 信封 → 内存增长到 ${memory.buffer.byteLength} 字节，仍 ${grown.result?.[0]?.id === 'echo-live' ? 'OK' : 'FAIL'}`);

// ④ 太短的信封（连方法名都读不到）不能崩
const shortPtr = instance.exports.a2a_alloc(4);
const shortPacked = instance.exports.a2a_call(shortPtr, 4);
const shortLen = Number(BigInt.asUintN(64, shortPacked) >> 32n);
const shortPtrOut = Number(BigInt.asUintN(64, shortPacked) & 0xffffffffn);
const shortOut = JSON.parse(Buffer.from(new Uint8Array(memory.buffer, shortPtrOut, shortLen)).toString('utf8'));
console.log(`短信封 → ${JSON.stringify(shortOut)} ${shortOut.error ? 'OK' : 'FAIL'}`);
