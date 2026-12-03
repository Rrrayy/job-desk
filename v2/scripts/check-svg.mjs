import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
let failures = 0;

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const stack = [];
  let ok = true;
  let error = '';

  const tag = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g;
  let match;
  while ((match = tag.exec(source))) {
    const [, closing, name, , selfClosing] = match;
    if (selfClosing === '/') continue;
    if (closing === '/') {
      const open = stack.pop();
      if (open !== name) {
        ok = false;
        error = `闭合不匹配：期望 </${open}>，得到 </${name}>`;
        break;
      }
    } else {
      stack.push(name);
    }
  }
  if (ok && stack.length) {
    ok = false;
    error = `未闭合：${stack.join(', ')}`;
  }

  const bare = source.match(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g);
  if (bare?.length) {
    ok = false;
    error += ` 裸 & 共 ${bare.length} 处`;
  }

  if (!ok) failures += 1;
  console.log(`${ok ? 'OK  ' : 'BAD '}${file}${ok ? '' : `  ${error}`}`);
}

process.exit(failures ? 1 : 0);