/**
 * 实习僧源的解析测试（**全部吃 fixture，零网络**）。
 *
 * 为什么一条真请求都不发：这个源的限流悬崖是「同一 URL 约 6 次后 403」（实测）。
 * 拿测试去撞它，跑两次 CI 就把自己封了，然后所有人开始 `skip` 这个文件 —— 等于没有测试。
 * fixture 是 `__fixtures__/shixiseng-page.html`：**2 张卡片的最小片段**（4.5 KB），
 * 不是整页 591 KB（把别人的页面整份签进仓库，等于在自己机器上建镜像）。
 *
 * ⚠ 这个源唯一真正要紧的验收点是**解码**：岗位名/薪资里不许出现 `\uFFFD`（豆腐块）
 * 或裸 `&#x…`（没解）。下面第 ②③⑦ 条和最后一条表完整性就是钉这个的。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { joinPath, readText } from '../io.mjs';
import * as shixiseng from './shixiseng.mjs';
import glyphTable from './shixiseng-glyphs.json' with { type: 'json' };

const FIXTURE = joinPath(import.meta.dirname, '__fixtures__', 'shixiseng-page.html');
const html = readText(FIXTURE);
const parsed = shixiseng.parseList(html);

describe('shixiseng · parseList（fixture：2 张真实卡片）', () => {
  it('① 按 data-intern-id 切出 2 张卡（不是按 .intern-wrap）', () => {
    assert.equal(parsed.cards, 2);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.sourceId, 'shixiseng');
    assert.deepEqual(
      parsed.rows.map((row) => row.jobId),
      ['inn_zui4rxqyfui4', 'inn_9jekwreb51of'],
    );
  });

  it('② 岗位名解码正确 = 后端开发（无 \\uFFFD、无裸 &#x 残留）', () => {
    assert.equal(parsed.rows[0].jobTitle, '后端开发');
    assert.equal(parsed.rows[1].jobTitle, '后端开发');
    for (const row of parsed.rows) {
      assert.ok(!row.jobTitle.includes('\uFFFD'), `岗位名里有豆腐块：${row.jobTitle}`);
      assert.ok(!row.jobTitle.includes('&#x'), `岗位名里没解干净：${row.jobTitle}`);
    }
    // 原始片段长这样：`后&#xe2f6开发` —— 断言「不是它」才说明解码真的跑了
    assert.ok(html.includes('后&#xe2f6开发'));
  });

  it('③ 薪资解码正确：100-180/天 与 200-400/天（数字全是 PUA）', () => {
    assert.equal(parsed.rows[0].salary, '100-180/天');
    assert.equal(parsed.rows[1].salary, '200-400/天');
    for (const row of parsed.rows) {
      assert.ok(!row.salary.includes('&#x'), `薪资里没解干净：${row.salary}`);
      assert.ok(!row.salary.includes('\uFFFD'), `薪资里有豆腐块：${row.salary}`);
    }
  });

  it('④ 城市 = 广州 / 深圳（纯中文，不经字形表也对，但要走同一条解码路径）', () => {
    assert.equal(parsed.rows[0].city, '广州');
    assert.equal(parsed.rows[1].city, '深圳');
  });

  it('⑤ 链接是绝对 URL，且已去掉 ?pcm= 追踪参数', () => {
    assert.equal(parsed.rows[0].url, 'https://www.shixiseng.com/intern/inn_zui4rxqyfui4');
    assert.equal(parsed.rows[1].url, 'https://www.shixiseng.com/intern/inn_9jekwreb51of');
    for (const row of parsed.rows) {
      assert.ok(row.url.startsWith('https://www.shixiseng.com/intern/inn_'));
      assert.ok(!row.url.includes('?'));
    }
  });

  it('⑥ 表外 PUA 码位 → \\uFFFD 且 missing=1（绝不留原码位冒充原文）', () => {
    const decoded = shixiseng.decodeGlyphs('后端&#xf8fe开发', { e2f6: '端' });
    assert.equal(decoded.text, '后端\uFFFD开发');
    assert.equal(decoded.missing, 1);
    // 反证：表内有映射的码位不解成替换符
    assert.equal(shixiseng.decodeGlyphs('后&#xe2f6开发', { e2f6: '端' }).missing, 0);
  });

  it('⑦ 公司名锚点不串位：花姐伴你 / 蜀俊博凌（不是把岗位名抓成公司）', () => {
    assert.equal(parsed.rows[0].company, '花姐伴你');
    assert.equal(parsed.rows[1].company, '蜀俊博凌');
    assert.notEqual(parsed.rows[0].company, parsed.rows[0].jobTitle);
  });

  it('⑧ 整站只有实习 ⇒ 每张卡的 kind 都是 intern（不靠标题猜）', () => {
    assert.equal(parsed.rows.length, 2);
    for (const row of parsed.rows) assert.equal(row.kind, 'intern');
  });
});

describe('shixiseng · decodeGlyphs 的三种输入形态', () => {
  it('⑧ 双转义 &amp;#x…（属性里那 45 处）也能解', () => {
    assert.equal(shixiseng.decodeGlyphs('后&amp;#xe2f6开发').text, '后端开发');
    assert.equal(shixiseng.decodeGlyphs('&#xef77&#xe007&#xe007').text, '100');
  });

  it('⑨ 非 PUA 实体按普通字符输出（站点改成真字符/常规实体也不会坏）', () => {
    assert.equal(shixiseng.decodeGlyphs('&#x4e2d;&#x6587;').text, '中文');
    assert.equal(shixiseng.decodeGlyphs('后端开发').text, '后端开发'); // 已解码的文本原样返回
    assert.equal(shixiseng.decodeGlyphs('').text, '');
  });

  it('⑩ 拿不到绝对 URL ⇒ url 为空（不猜 /intern/inn_xxx），交给 normalize 判 MISSING_URL', () => {
    const synthetic = [
      '<div data-intern-id="inn_abcdefgh1234">',
      '<a href="/intern/inn_abcdefgh1234?pcm=x" class="title ellipsis font">后端</a>',
      '<span class="day font">100/天</span><span class="city ellipsis">北京</span>',
      '<a class="title ellipsis">某公司</a></div>',
    ].join('');
    const outcome = shixiseng.parseList(synthetic);
    assert.equal(outcome.cards, 1);
    assert.equal(outcome.rows[0].url, ''); // 相对路径不算
    assert.equal(outcome.rows[0].jobTitle, '后端');
  });

  it('⑪ glyphMisses 汇总进 parseList（表外码位越多，护栏越早响）', () => {
    const synthetic =
      '<div data-intern-id="inn_aaaaaaaaaaaa">' +
      '<a href="https://www.shixiseng.com/intern/inn_aaaaaaaaaaaa" class="title ellipsis font">后&#xf8fe开发</a>' +
      '<span class="day font">&#xf8fe00/天</span><span class="city ellipsis">北京</span>' +
      '<a class="title ellipsis">某公司</a></div>';
    const outcome = shixiseng.parseList(synthetic);
    assert.equal(outcome.cards, 1);
    assert.equal(outcome.glyphMisses, 2); // 岗位名 1 + 薪资 1
    // 1/1 > 0.2 ⇒ guardBatch 会判 GLYPH_DECAY（这里只证明分子被数到了）
    assert.ok(outcome.glyphMisses / outcome.cards > 0.2);
  });
});

describe('shixiseng · 声明与字形表', () => {
  it('⑫ listUrl 形状：keyword 与城市都编码，且落在 endpoints 的 urlPrefix 下', () => {
    assert.equal(
      shixiseng.listUrl('后端'),
      `https://www.shixiseng.com/interns?keyword=${encodeURIComponent('后端')}&city=${encodeURIComponent('全国')}`,
    );
    assert.ok(shixiseng.listUrl('后端').startsWith(shixiseng.endpoints[0].urlPrefix));
    // 该源的声明口径：整站只有实习 ⇒ jobTypeAllow 必须是 null（跳过这一步，不是过滤 0 条）
    assert.equal(shixiseng.filters.jobTypeAllow, null);
    assert.equal(shixiseng.filters.titleAllow, null);
    assert.equal(shixiseng.channel, '实习僧');
    assert.equal(shixiseng.intervalHours, 6);
    assert.equal(shixiseng.readOnlyEndpoints.length, 0);
  });

  it('⑬ 字形表 98 条：全部落在 PUA 区间、值都是单字符、且覆盖 fixture 用到的全部码位', () => {
    const entries = Object.entries(glyphTable);
    assert.equal(entries.length, 98);
    for (const [hex, char] of entries) {
      assert.match(hex, /^[0-9a-f]{4}$/);
      const codePoint = parseInt(hex, 16);
      assert.ok(codePoint >= 0xe000 && codePoint <= 0xf8ff, `${hex} 不在 PUA 区间`);
      assert.equal([...char].length, 1, `${hex} 的值不是单字符：${char}`);
    }
    // fixture 里出现的每个 PUA 码位都必须在表里（否则解析结果会有豆腐块）
    const used = new Set([...(html ?? '').matchAll(/&#x([0-9a-fA-F]{4})/g)].map((m) => m[1].toLowerCase()));
    const missing = [...used].filter((hex) => !glyphTable[hex]);
    assert.deepEqual(missing, []);
    assert.equal(parsed.glyphMisses, 0);
  });
});
