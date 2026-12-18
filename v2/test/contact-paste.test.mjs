import test from 'node:test' // 运行本地识别用例。
import assert from 'node:assert/strict' // 校验预览输出。
import {parse_contact} from '../frontend/src/contact.ts' // 使用界面实际解析函数。
test('岗位粘贴保留带参数的链接与薪资',()=>{ // 一行多个标签。
	const fields=parse_contact('公司：甲 职位：C++ 工程师 城市：上海 薪资：20-30K·14薪\nhttps://www.zhipin.com/job_detail/A.html?a=1&b=2') // 模拟分享。
	assert.deepEqual(fields,{company:'甲',title:'C++ 工程师',city:'上海',salary:'20-30K·14薪',url:'https://www.zhipin.com/job_detail/A.html?a=1&b=2'}) // 检查边界。
}) // 结束标签用例。
test('表格空列与分享标题可核对',()=>{ // 兼容常用输入。
	assert.equal(parse_contact('示例甲\t后端\t\t20K').salary,'20K') // 不错位。
	assert.equal(parse_contact('【示例乙招聘数据工程师】 - BOSS直聘').title,'数据工程师') // 删除平台尾注。
	assert.equal(parse_contact('只有正文').company,'') // 不凭空补公司。
	assert.throws(()=>parse_contact('公司：甲\n公司：乙'),/多个岗位/) // 拒绝混合。
	assert.throws(()=>parse_contact('公司名称\t岗位名称\t城市\t薪资'),/表头/) // 表头不能伪装岗位。
}) // 结束格式用例。
import {review_contacts} from '../frontend/src/contact.ts' // 验证批量登记的实际输入。
test('跨城同名岗位、表头、空列和重复链接分开核对',()=>{ // 模拟从表格复制。
	const raw=['公司\t岗位名称\t城市','甲\t工程师\t杭州','甲\t工程师\t上海','甲\t工程师\t上海','\t工程师\t深圳','乙\t经理\t北京\t30K\thttps://www.zhipin.com/job_detail/Ab.html?from=1'].join('\r\n') // 混合多种输入。
	const rows=review_contacts(raw,[{company:'甲',title:'工程师',city:'杭州',status:'applied'},{company:'乙',title:'经理',status:'interview_1',url:'https://www.zhipin.com/job_detail/Ab.html?from=2'}]) // 旧记录优先。
	assert.deepEqual(rows.filter(row=>!row.reason).map(row=>row.line),[3]) // 仅新城市可新增。
	assert.equal(rows[3].reason,'本批疑似重复') // 重复行不计入新增。
	assert.match(rows[4].reason,/缺少公司名称|补齐公司和岗位/) // 空公司列不允许左移成有效岗位。
	assert.equal(rows[5].reason,'台账已有相似岗位') // 追踪参数不影响岗位身份。
	assert.throws(()=>review_contacts('甲|后端\n'.repeat(101),[]),/100/) // 超限不截断。
	assert.match(review_contacts('甲|后端', [{company:'甲',title:'后端',city:'北京',status:'applied'},{company:'甲',title:'后端',city:'上海',status:'interview_1'}])[0].reason,/多个同名岗位/) // 城市缺失时不误配。
	assert.equal(review_contacts('新公司|新岗位|北京|20K|https://www.zhipin.com/job_detail/Ab.html', [{company:'旧公司',title:'旧岗位',status:'applied',url:'https://www.zhipin.com/job_detail/Ab.html'}])[0].reason,'') // 相同链接不合并不相关岗位名。
}) // 结束批量核对。
test('部分保存后重试只提交剩余岗位',()=>{ // 模拟首行成功后网络中断。
	const raw='甲|开发\n乙|测试' // 两条不同岗位。
	const first=review_contacts(raw,[])[0].fields // 模拟刷新后的台账。
	assert.deepEqual(review_contacts(raw,[{...first,status:'contacted'}]).filter(row=>!row.reason).map(row=>row.fields.company),['乙']) // 已成功行自动跳过。
}) // 结束重试用例。
test('多段 BOSS 分享可连续粘贴并各自核对',()=>{ // 不要求用户逐家改格式。
	const raw='【甲公司招聘后端工程师】\n地点：上海\n薪资：20-30K\n\n【乙公司招聘 C++ 工程师】\n工作地点：南京\n薪资：25-35K' // 两条分享以空行分隔。
	const rows=review_contacts(raw,[]) // 统一识别预览。
	assert.deepEqual(rows.map(row=>[row.line,row.fields.company,row.fields.title,row.fields.city,row.fields.salary]),[[1,'甲公司','后端工程师','上海','20-30K'],[5,'乙公司','C++ 工程师','南京','25-35K']]) // 原始行号和字段保持准确。
}) // 完成多段分享核对。
test('连续 BOSS 分享标题自动分条且单条 JD 空段落不被误拆',()=>{ // 适配从聊天列表连续复制。
	const rows=review_contacts('【甲公司招聘后端】\n城市：上海\n职责：维护接口\n\n要求：熟悉数据库\n【乙公司招聘前端】\n城市：杭州',[]) // 分享正文可含自然段。
	assert.deepEqual(rows.map(row=>row.fields.company),['甲公司','乙公司']) // 新分享标题才开始下一岗位。
	const one=review_contacts('【甲公司招聘后端】\n城市：上海\n\n工作职责\n负责服务端开发',[]) // 单条 JD 保留段落。
	assert.equal(one.length,1) // 空段落不制造额外岗位。
}) // 完成连续分享边界检查。
test('普通字段文本允许分行输入且多条记录按空行分块',()=>{ // 不需要重新整理成表格。
	const raw='公司：甲公司\n职位：后端\n城市：上海\n薪资：20K\n\n公司：乙公司\n职位：客户端\n城市：杭州' // 用户逐条粘贴分享字段。
	assert.deepEqual(review_contacts(raw,[]).map(row=>[row.line,row.fields.company,row.fields.title]),[[1,'甲公司','后端'],[6,'乙公司','客户端']]) // 按原文顺序展示。
}) // 完成分行字段核对。
test('大批表格中的缺项和重复项不会挡住有效岗位',()=>{ // 每行独立核对。
	const lines=Array.from({length:30},(_,index)=>'示例公司'+index+'|研发|上海') // 模拟多家公司。
	const rows=review_contacts([...lines,'缺少字段',lines[0]].join('\n'),[]) // 混入一条无效和一条重复。
	assert.equal(rows.length,32) // 每个来源行都保留。
	assert.equal(rows.filter(row=>!row.reason).length,30) // 有效岗位不被整批拒绝。
	assert.match(rows[30].reason,/补齐公司和岗位/) // 无效行有原因。
	assert.equal(rows[31].reason,'本批疑似重复') // 重复行有提示。
	assert.equal(rows[0].original,lines[0]) // 核对原文与实际行一致。
}) // 完成混合批次验证。
