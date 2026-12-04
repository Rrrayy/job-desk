# 第三方作品与许可

本项目**吸收**了以下开源主题的排版取舍 —— 分区标题的字距与分隔线、时间右对齐、
双栏的信息分工、技能做成标签。但没有整份照搬它们的 CSS 或模板文件：
我们的渲染器按自己的 Markdown 结构重写，字体栈换成中文可读的组合。

下面保留原作品的版权与许可声明：这些设计源于它们，MIT 要求保留声明。

---

## jsonresume-theme-even

- 仓库：https://github.com/rbardini/jsonresume-theme-even
- 作者：Rubens R. Bardini（rbardini）
- 许可：MIT
- 吸收了什么：左侧窄栏放分区标题（右对齐）、浅色抬头区、1.25 的字号阶、
  时间轴竖线与圆点、技能渲染为标签

```
MIT License

Copyright (c) 2020 Rubens R. Bardini

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## jsonresume-theme-stackoverflow

- 仓库：https://github.com/phoinixi/jsonresume-theme-stackoverflow
- 作者：phoinixi
- 许可：MIT
- 吸收了什么：双栏的信息分工（左栏放「查得到」的，右栏放「要读」的）、
  日期右浮动、技能做成关键词标签、8pt 间距网格

```
MIT License

Copyright (c) 2016 Francesco Esposito

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 参考但未使用代码

以下项目只读过文档与设计思路，没有拷贝任何代码：

- [RenderCV](https://github.com/rendercv/rendercv)（MIT）—— 内容与版式分离、严格校验
- [OpenResume](https://github.com/xitanggg/open-resume)（AGPL-3.0）—— 「导出后用解析器读回来自检」这一做法
- [ai-job-search](https://github.com/ai-job-search-dev/ai-job-search) —— 两段式评审（起草 + 独立审计）

AGPL 项目的代码没有被复制，只吸收了公开的设计理念。