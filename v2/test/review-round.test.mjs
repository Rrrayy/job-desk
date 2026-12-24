import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviewInterval } from '../core/interview.mjs';
import { shiftDay } from '../core/todo.mjs';
import { startServer } from '../server.mjs';

async function with_server(run) {
	const directory = mkdtempSync(join(tmpdir(), 'jobdesk-review-round-'));
	mkdirSync(join(directory, 'leads'), { recursive: true });
	writeFileSync(join(directory, 'leads', 'latest.json'), JSON.stringify({ generatedAt: '', sources: [], total: 0, leads: [] }), 'utf8');
	const original_log = console.log;
	console.log = () => {};
	const { server, address } = await startServer({ port: 0, logFile: join(directory, 'events.jsonl'), dataDir: directory });
	try {
		return await run({ base: address, directory, log_file: join(directory, 'events.jsonl') });
	} finally {
		console.log = original_log;
		await new Promise((resolve) => server.close(resolve));
		rmSync(directory, { recursive: true, force: true });
	}
}

async function post_json(base, path_or_body, payload) {
	const path = typeof path_or_body === 'string' ? path_or_body : '/api/events';
	const body = typeof path_or_body === 'string' ? payload : path_or_body;
	return fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

function local_day(date = new Date()) {
	const pad = (value) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

test('今日复习完整一轮：读取到期题与回答，连续自评后写入复习历史并安排下次日期', async () => {
	await with_server(async ({ base, log_file }) => {
		const today = local_day();
		const answer = 'RDB 快照与 AOF 日志；AOF 更耐丢数据，RDB 恢复更快。';
		const added = await post_json(base, { type: 'studyCard', cardId: 'sc_round', data: { question: 'Redis 持久化有哪几种方式？', answer, category: 'Redis' } });
		assert.equal(added.status, 200);

		const before = await (await fetch(`${base}/api/interviews`)).json();
		const card = before.cards.find((item) => item.id === 'sc_round');
		assert.equal(card.answer, answer); // 复习页点「显示回答」读取的正文。
		assert.equal(card.dueDate, today); // 新题当天进入今日复习。
		assert.equal(card.reviewCount, 0);
		assert.deepEqual(card.reviews, []);
		assert.equal((await (await fetch(`${base}/api/interviews/summary`)).json()).reviewDue, 1);

		let previous = 0;
		for (const [index, [rating, review_id]] of [['again', 'rv_round_1'], ['hard', 'rv_round_2'], ['good', 'rv_round_3']].entries()) {
			const response = await post_json(base, { type: 'studyReview', cardId: 'sc_round', reviewId: review_id, rating });
			assert.equal(response.status, 200);
			const current = (await response.json()).interviews.cards.find((item) => item.id === 'sc_round');
			const interval = reviewInterval(rating, previous);
			assert.equal(current.reviewCount, index + 1);
			assert.equal(current.intervalDays, interval);
			assert.equal(current.dueDate, shiftDay(today, interval));
			const history = current.reviews.at(-1);
			assert.equal(history.id, review_id);
			assert.equal(history.rating, rating);
			assert.equal(history.intervalDays, interval);
			assert.match(history.at, /^\d{4}-\d{2}-\d{2}T/);
			previous = interval;
		}

		const after = (await (await fetch(`${base}/api/interviews`)).json()).cards.find((item) => item.id === 'sc_round');
		assert.deepEqual(after.reviews.map((item) => item.rating), ['again', 'hard', 'good']); // 三轮自评按顺序写入历史。
		assert.equal(after.lapses, 1); // 仅「没答出」累计错误次数。
		assert.equal((await (await fetch(`${base}/api/interviews/summary`)).json()).reviewDue, 0); // 已安排到未来，不再出现在今日复习。

		const replay = await post_json(base, { type: 'studyReview', cardId: 'sc_round', reviewId: 'rv_round_3', rating: 'good' });
		assert.equal(replay.status, 400);
		assert.match((await replay.json()).error, /复习记录已保存/);
		const review_events = readFileSync(log_file, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line)).filter((event) => event.type === 'studyReview');
		assert.equal(review_events.length, 3); // 重复提交没有追加第四条历史。
	});
});
