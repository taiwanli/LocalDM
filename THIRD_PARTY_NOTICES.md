# Third-Party Notices

LocalDM v1.4.0 在界面层使用以下两个开源运行时依赖。项目不修改其源码，仅通过公开 API 与样式表集成。两个依赖均无运行时传递依赖。

## Glisse 1.0.2

- 用途：液态玻璃控件、弹窗与光学折射材质；导入 `glisse/styles.css`，使用 `Button`、`Input`、`SearchField`、`Select`、`SegmentedControl`、`Switch`、`Dialog`、`Modal` 等组件。
- 来源：<https://github.com/0kzh/glisse>
- 主页：<https://glisse.kelvinzhang.com>
- 许可：MIT License

```text
MIT License

Copyright (c) 2026 Kelvin Zhang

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

## Motion 15.0.3

- 用途：React 动效编排；使用 `motion`、`AnimatePresence` 与 `MotionConfig` 实现侧栏与设置导航的选中胶囊、任务行进出场与重排、拖放遮罩与 Toast 过渡。
- 来源：<https://github.com/motiondivision/motion>
- 主页：<https://motion.dev>
- 许可：MIT License

```text
The MIT License (MIT)

Copyright (c) 2024 [Motion](https://motion.dev) B.V.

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

## 说明

- 以上版本号与许可信息取自本地 `node_modules/glisse/package.json`、`node_modules/glisse/LICENSE`、`node_modules/motion/package.json` 与 `node_modules/motion/LICENSE.md`。
- 调研阶段参考过的其他开源项目（如 Liquid Glass UI、Glass-HQ、React Bits）没有被引入依赖、复制源码或打包进发行物，因此不列入本声明。
- 项目自身许可见根目录 `LICENSE`（MIT）。