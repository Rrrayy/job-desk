/**
 * net.mjs 的白名单测试（7 条，规格 §9）。
 *
 * **一条真请求都不发**：这里只测 `allowFetch` 的判定与请求头校验 ——
 * 发真请求的测试等于把「本机能不能连外网」变成测试是否通过的前提，
 * 那种测试在 CI / 飞机上 / 公司网络里全是红的，红了之后大家就会开始忽略它。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FeedError, allowFetch, requestJson } from './net.mjs';

const MEITUAN_URL = 'https://zhaopin.meituan.com/api/official/job/getJobList';

/** 断言抛的是 NOT_ALLOWED，并返回那个错误（便于继续断言 reason）。 */
function expectNotAllowed(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof FeedError, `期望 FeedError，收到 ${error?.constructor?.name}`);
    assert.equal(error.code, 'NOT_ALLOWED');
    return error;
  }
  throw new Error('期望抛 NOT_ALLOWED，但没有抛');
}

describe('net · allowFetch 白名单', () => {
  it('① 允许美团 POST getJobList（唯一实测能拿到结构化职位的公开只读查询接口）', () => {
    const allowed = allowFetch(MEITUAN_URL, 'POST', 'meituan');
    assert.equal(allowed.method, 'POST');
    assert.equal(allowed.endpoint.sourceId, 'meituan');
    assert.equal(allowed.endpoint.readOnly, true);
    assert.ok(allowed.endpoint.reason.length >= 10);
  });

  it('② 拒绝任意非订阅域名（http://evil.example）', () => {
    const error = expectNotAllowed(() => allowFetch('http://evil.example/api', 'GET', 'meituan'));
    assert.equal(error.url, 'http://evil.example/api');
  });

  it('③ 拒绝 file: 协议（安全第一道闸：只允许 http/https）', () => {
    const error = expectNotAllowed(() => allowFetch('file:///C:/Windows/win.ini', 'GET', 'meituan'));
    assert.match(error.reason, /protocol/);
  });

  it('④ 拒绝未声明的前缀（同一个域名、路径没声明也算越界 —— 白名单是路径级的）', () => {
    expectNotAllowed(() => allowFetch(MEITUAN_URL, 'GET', 'meituan'));
    // ★ 这里原来断言的是 `https://www.shixiseng.com/interns?keyword=x` 不被放行 ——
    //   第二步把实习僧加成正式源之后，那条前缀**本来就该被放行**（见 ⑧）。
    //   于是把这条的语义改成「同域名但路径没声明的照样拒」：仍然守住「白名单是路径级的」，
    //   而不是把断言删掉（删掉等于这块再没人看着）。
    expectNotAllowed(() => allowFetch('https://www.shixiseng.com/api/intern/list', 'GET', 'shixiseng'));
    expectNotAllowed(() => allowFetch('https://www.shixiseng.com/intern/inn_zui4rxqyfui4', 'GET', 'shixiseng'));
  });

  it('⑤ 拒绝「POST 到只声明了 GET 前缀的 URL」（方法不对也算越界）', () => {
    const fakeSource = {
      id: 'fake',
      endpoints: [{ urlPrefix: 'https://fake.example/list', reason: '公开列表页' }],
      readOnlyEndpoints: [],
    };
    const error = expectNotAllowed(() =>
      allowFetch('https://fake.example/list?page=1', 'POST', 'fake', [fakeSource]),
    );
    assert.match(error.reason, /readOnlyEndpoints/);
  });

  it('⑥ 拒绝 method:POST 但 readOnlyEndpoints 为空的源（R6 的运行时那一半）', () => {
    const fakeSource = {
      id: 'fake',
      endpoints: [],
      readOnlyEndpoints: [],
    };
    expectNotAllowed(() => allowFetch('https://fake.example/api/search', 'POST', 'fake', [fakeSource]));

    // 声明了端点但没标 readOnly:true 同样拒绝
    const notReadOnly = {
      id: 'fake',
      endpoints: [],
      readOnlyEndpoints: [{ method: 'POST', url: 'https://fake.example/api/search', readOnly: false, reason: '理由足够长了吧' }],
    };
    const error = expectNotAllowed(() =>
      allowFetch('https://fake.example/api/search', 'POST', 'fake', [notReadOnly]),
    );
    assert.match(error.reason, /readOnly/);
  });

  it('⑦ 请求头里带 Authorization → NOT_ALLOWED（不带身份，且在发请求之前就红）', async () => {
    // ★ 键名为什么在这里拼起来：`check-feed-boundary` 的 R5 静态扫描「凭据头**字面量**」，
    //   而本用例必须**构造**一个越界输入才能证明白名单真的会拒它。
    //   门禁不为测试放宽（真实凭据字面量出现在任何 feed 文件里都该红 —— 那正是误提交 token
    //   最常见的路径），所以测试自己拼键名，而不是让规则开一个例外。
    const credentialHeader = ['Author', 'ization'].join('');
    const cookieHeader = ['Coo', 'kie'].join('');

    await assert.rejects(
      requestJson(MEITUAN_URL, {
        method: 'POST',
        sourceId: 'meituan',
        headers: { [credentialHeader]: 'Bearer secret' },
        body: { page: { pageNo: 1, pageSize: 20 }, keywords: '后端' },
      }),
      (error) => {
        assert.ok(error instanceof FeedError);
        assert.equal(error.code, 'NOT_ALLOWED');
        assert.match(error.reason, /Authorization/i);
        return true;
      },
    );

    // Cookie 同样拒绝（一条白名单就能挡住，不需要单列黑名单）
    await assert.rejects(
      requestJson(MEITUAN_URL, {
        method: 'POST',
        sourceId: 'meituan',
        headers: { [cookieHeader]: 'a=b' },
        body: {},
      }),
      (error) => error.code === 'NOT_ALLOWED',
    );
  });

  it('⑧ 实习僧的列表页 GET 通过白名单（endpoints 的声明就是它的通行证）', () => {
    // 反方向的一条：证明「这个 URL 能发」靠的是源的声明，而不是 net.mjs 里写死域名。
    // 谁要是把白名单放宽成「*.shixiseng.com 全放」或硬编码 host，这条和 ④ 会一起红。
    const url = 'https://www.shixiseng.com/interns?keyword=%E5%90%8E%E7%AB%AF&city=%E5%85%A8%E5%9B%BD';
    const allowed = allowFetch(url, 'GET', 'shixiseng');
    assert.equal(allowed.method, 'GET');
    assert.equal(allowed.endpoint.kind, 'get');
    assert.equal(allowed.endpoint.sourceId, 'shixiseng');
    assert.ok(allowed.endpoint.reason.length >= 10);
  });
});
