/**
 * core/todo.mjs —— 自己的日程与提醒。纯函数，零 IO。
 *
 * 为什么要它：「今天」原来只会从投递记录里推算出三类待办，用户没办法主动记一件事
 * （周三一面、周五交材料、周末改简历）。v1 有独立的日历与「记一件事」，v2 迁移时丢了。
 *
 * 设计上的两个边界：
 * 1. **待办是独立对象**，不挂在投递上。有的待办跟某家公司无关（改简历），
 *    有的有关（一面），后者用 `appId` 关联，但没有也能活。
 * 2. **只到「天」和「时间点」**，不做重复规则（每周一）。真要重复，手动记几次更快。
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 日期必须是一个真实存在的日历日，不能只看 YYYY-MM-DD 形状。 */
export function isCalendarDate(value) {
  const text = String(value ?? '');
  if (!DAY.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** 标准化一个确切的日期：只收 YYYY-MM-DD，不截断时间戳或后缀。 */
export function parseCalendarDate(value) {
  const text = String(value ?? '').trim();
  return isCalendarDate(text) ? text : null;
}

/** 从命令行/网页表单里解析出一条待办。解析失败返回 `{ error }`，不抛。 */
export function parseTodo(input) {
  const title = String(input?.title ?? '').trim();
  if (!title) return { error: '待办内容不能为空' };

  const date = parseCalendarDate(input?.date ?? input?.at ?? '');
  if (!date) return { error: `日期必须是有效的 YYYY-MM-DD 日历日，收到的是「${input?.date ?? ''}」` };

  const time = String(input?.time ?? '').trim();
  if (time && !TIME.test(time)) return { error: `时间要写成 HH:MM（24 小时制），收到的是「${time}」` };

  return {
    todo: {
      title,
      date,
      time: time || '',
      note: String(input?.note ?? '').trim(),
      // 可选：挂到某条投递上（比如「一面」）。没有就不挂。
      appId: String(input?.appId ?? '').trim(),
    },
  };
}

/**
 * 从事件流里还原待办表。与 model.fold 分开：待办不是投递，别混进状态机。
 *
 * 事件形态：
 *   { type: 'todo',     todoId, data: { title, date, time, note, appId } }
 *   { type: 'todoDone', todoId }
 *   { type: 'todoDrop', todoId }
 */
export function foldTodos(events) {
  const todos = new Map();
  for (const event of events ?? []) {
    if (event?.type === 'todo') {
      const parsed = parseTodo(event.data ?? {});
      if (parsed.error) continue; // 坏数据跳过，不写坏表
      todos.set(event.todoId, {
        id: event.todoId,
        ...parsed.todo,
        createdAt: event.at,
        doneAt: '',
        droppedAt: '',
      });
      continue;
    }
    const todo = todos.get(event?.todoId);
    if (!todo) continue;
    if (event.type === 'todoDone') {
      if (!todo.doneAt && !todo.droppedAt) todo.doneAt = event.at;
    }
    if (event.type === 'todoDrop') {
      if (!todo.doneAt && !todo.droppedAt) todo.droppedAt = event.at;
    }
    if (event.type === 'todoEdit') {
      if (todo.doneAt || todo.droppedAt) continue;
      const parsed = parseTodo({ ...todo, ...(event.data ?? {}) });
      if (!parsed.error) Object.assign(todo, parsed.todo);
    }
  }
  return [...todos.values()];
}

/** 还没完成也没删掉的。 */
export function openTodos(todos) {
  return (todos ?? []).filter((todo) => !todo.doneAt && !todo.droppedAt);
}

/** 某天（YYYY-MM-DD）的待办，按时间排，没时间的排最后。 */
export function todosOn(todos, date) {
  return openTodos(todos)
    .filter((todo) => todo.date === date)
    .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));
}

/**
 * 今天该处理的：今天及以前没完成的（逾期单独标出）。
 *
 * @param {Array<object>} todos
 * @param {string} today YYYY-MM-DD
 * @returns {{ today: Array<object>, overdue: Array<object>, upcoming: Array<object> }}
 */
export function todoDigest(todos, today, { upcomingDays = 7 } = {}) {
  const open = openTodos(todos);
  const overdue = open.filter((todo) => todo.date < today).sort((a, b) => a.date.localeCompare(b.date));
  const todayList = open.filter((todo) => todo.date === today).sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));
  const limit = shiftDay(today, upcomingDays);
  const upcoming = open
    .filter((todo) => todo.date > today && todo.date <= limit)
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  return { today: todayList, overdue, upcoming };
}

/** YYYY-MM-DD 加减天数。不引第三方库，也不需要处理时区（都是本地日历日）。 */
export function shiftDay(date, days) {
  const base = new Date(`${date}T00:00:00`);
  base.setDate(base.getDate() + days);
  const year = base.getFullYear();
  const month = String(base.getMonth() + 1).padStart(2, '0');
  const day = String(base.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 月视图网格：从一个月的 1 号往前补到周一，凑满 6 行 × 7 列。
 *
 * @param {number} year
 * @param {number} month 1–12
 * @returns {Array<{ date: string, inMonth: boolean, weekday: number }>}
 */
export function monthGrid(year, month) {
  const first = new Date(year, month - 1, 1);
  // getDay(): 0=周日。日历以周一开头，所以 +6 再取模
  const offset = (first.getDay() + 6) % 7;
  const cells = [];
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(year, month - 1, 1 - offset + index);
    const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    cells.push({ date: iso, inMonth: date.getMonth() === month - 1, weekday: (date.getDay() + 6) % 7 });
  }
  return cells;
}