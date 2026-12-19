# 第三方作品与许可

## 界面动效

[Animate.css 4.1.1](https://github.com/animate-css/animate.css/tree/v4.1.1) 的 fadeIn、fadeInUp、zoomIn、pulse 和 shakeX 经重命名、缩小幅度后用于本地界面。MIT 许可全文随 [共享样式表](v2/web/styles.css) 分发。

## 版式结构参考

简历版式的骨架参考了 [jianli.kamacoder.com](https://jianli.kamacoder.com/) 的三套模板：

- **简洁单栏** —— 分区标题左侧竖条、时间右对齐、条目间虚线
- **深色侧栏** —— 左侧深色栏放联系方式与技能，右侧彩色块状分区标题
- **居中抬头** —— 姓名居中、头像固定在右上、分区标题下一条主题色细线

**CSS 是本项目自己写的**（没有逐字复制对方的样式表），字号与间距按中文阅读调整；
渲染器也按我们自己的 Markdown 结构实现。这里记录的是「结构参考」这一事实。

如果对方认为这种参考方式不合适，可以只改 `v2/core/resume-layouts.mjs` 里的对应
渲染函数，不会影响其他功能。

---

## 设计思路参考（未使用代码）

- [RenderCV](https://github.com/rendercv/rendercv)（MIT）—— 内容与版式分离、严格校验
- [jsonresume-theme-even](https://github.com/rbardini/jsonresume-theme-even)（MIT）——
  分区标题放在左栏、字号阶的比例
- [jsonresume-theme-stackoverflow](https://github.com/phoinixi/jsonresume-theme-stackoverflow)（MIT）——
  双栏的信息分工、日期右浮动
- [OpenResume](https://github.com/xitanggg/open-resume)（AGPL-3.0）—— 「导出后用解析器读回来自检」这一做法
- [ai-job-search](https://github.com/ai-job-search-dev/ai-job-search) —— 两段式评审（起草 + 独立审计）

上述项目的**代码没有被复制**：AGPL 的尤其没有，只吸收了公开的设计理念。