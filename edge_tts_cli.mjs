import fs from 'node:fs';

const [, , text, out, voice = 'zh-CN-XiaoyiNeural'] = process.argv;
if (!text || !out) {
  console.error('usage: node edge_tts_cli.mjs <text> <out.mp3> [voice]');
  process.exit(2);
}
const mod = await import('file:///C:/Users/宇/.dsh/profiles/desktop/node_modules/@andresaya/edge-tts/dist/index.js');
const EdgeTTS = mod.EdgeTTS ?? mod.default?.EdgeTTS;
const tts = new EdgeTTS();
const r = await tts.generate(text, voice, { timeout: 30000 });
fs.writeFileSync(out, r.audio);
console.log('saved', out, r.audio.length);
