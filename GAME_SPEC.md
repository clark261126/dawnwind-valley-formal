# Dawnwind Valley — GAME_SPEC（正式版，2026-12-24 开放后新会话重做）

## 定位
风格化低多边形 3D 开放世界，首屏即游戏（无菜单页）：第三人称角色站在山坡村庄，
远景同框海湾/灯塔/雪山/热气球，HUD 齐全。评委看截图+源码大纲，首屏决定生死。

## 核心循环
探索 5 个地标（村庄 Elder Rowan → Mirror Crystal → Starspire Tower → Mistwood Runes
→ Obsidian Crest → 返回长老）完成任务链；收集 12 颗星辰碎片；风之滑翔翼 + 热气流上升；
召唤越野 Rover 漂移蓄力涡轮；Grand Prix 计时赛（信标门）；连击计分（combo 倍率）；
昼夜循环；小地图/全图；合成音效（WebAudio，无外部音频）。

## 操作
WASD 移动/驾驶/滑翔俯仰，鼠标视角，Shift 疾跑/氮气，Space 跳跃/空中开滑翔/漂移，
E 交互，R 召唤 Rover，G 计时赛，T 昼夜，C 空中自由相机，U 隐藏 HUD（拍照），
M 地图，H 帮助，P 性能面板，V 音效，Esc 暂停/关闭，B Debug。

## 技术红线
- 单文件 `game/index.html` ≤1MiB，完全离线：无任何网络请求、无 CDN、无外部图片/模型/音频；
  Three.js min 版内联或纯 WebGL；全部程序化生成。
- delta-time 截断（防切后台跳帧）；resize 处理；碰撞与地形高度一致（相机地形钳制）；
  dispose 清理；InstancedMesh 散布植被/岩石；像素比封顶；普通笔记本流畅，
  软件渲染下零报错。
- 源码模块注释分段（Terrain/Sky/Player/Quests/HUD…），函数名自解释。
- 热气流环视觉 subtle（v10.1 教训：不要喧宾夺主）；相机不得穿地。

## 10 分评分卡
手感 / 视觉 / 闭环 / 性能 各 10 分，每轮 QA 给分 + Top3 代码级改造清单。

## Iteration Log
- v0.1（2026-12-24）：正式版脚手架 + 本规格；Neon Canvas 新会话生成完整代码。
