# AxioGraph

数学 PDF → 知识图谱工作台。上传一本数学书，逐页把定义、定理、证明和它们的关系提取成可审阅的知识图谱——AI 提取候选，人确认入图，每个节点带页码溯源。

**页级人机协作**：AI 一次只分析 1–3 页，产出候选节点/关系，人工确认或驳回后才写入图谱。不做整本全自动批处理——数学书的结构密度撑不起无人审阅，增量 + 可审阅 + 可溯源才是能用的形态。

## 功能

- **页级 AI 提取**：选页窗口（1/2/3 页）→ AI 生成候选实体与关系 → 工作台内确认/驳回/合并/8 秒撤销 → 入图。同名节点自动合并，支持 PROOF 独立成节点（PROVES 边）。
- **本地公式识别**：texify（ONNX，CPU）把公式区域转 LaTeX；含中文标注的公式保留人工审查。交换图（矢量箭头判定）单独还原态射关系，示意/装饰图排除。
- **定理环境识别**：无 LLM、~30ms/页，识别定义/定理/引理/证明/公理等环境并框选展示（中文教材排版的抗书内引用防线）。
- **图谱管理**：软删/回收站、批量删除级联、标签与筛选、AI 待审队列、关系增删改、dagre 层级视图（依赖自左向右分层）与力导向切换。
- **问答**：划选问 AI（小节上下文三级回退）、按页问答记录。
- **扫描页只读**：无文字层的页禁止 OCR 与提取，只许查看。

## 架构

```
backend/   FastAPI + SQLite。PyMuPDF 单一文本源，texify/rapidocr 本地 ONNX，
           LLM 走一个 OpenAI 兼容端点（见下）
frontend/  React + TypeScript，TipTap 编辑器、Cytoscape 图谱、KaTeX、zustand
```

PDF、识别缓存、图谱全在本地（SQLite + 文件系统）；唯一出网的是 LLM 调用。

## 快速开始

需要 Python 3.12+ 和 Node 18+。

```bash
# 1. 后端
cd backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                                # 然后编辑，见下节
python -m uvicorn main:app --host 127.0.0.1 --port 8000

# 2. 前端（另开终端）
cd frontend
npm install
npm run dev        # http://127.0.0.1:5173

# 3. 验收
python scripts/smoke.py
```

Windows 有一条龙脚本：`.\start.ps1`（后端健康检查 + 前端）。

## LLM 接入

前端不直连任何 LLM；后端只依赖**一个 OpenAI 兼容 chat 端点**，默认指向本机的 FreeLLMAPI 聚合网关（`127.0.0.1:31415`，一个本地 OpenAI 兼容聚合服务）。

**推荐配置方式：应用内设置面板**。启动后点顶栏右侧的「⚙ AI」按钮，填端点、API Key 和模型名，保存即时生效（存本地 SQLite，无需重启；清空字段回退 `.env` 默认），旁边「测试连接」当场验证。

也可以直接编辑 `backend/.env`（模板见 `backend/.env.example`）：

```ini
FREEAPI_BASE_URL=http://127.0.0.1:31415/v1   # 你的 OpenAI 兼容端点
FREEAPI_API_KEY=                              # 网关不要鉴权就留空
FREEAPI_MODEL=agnes-3.0-flash                 # 提取/对话用模型
FREEAPI_VISION_MODEL=glm-4.6v-flash           # 页图调用用视觉模型
FREEAPI_EMBEDDING_MODEL=auto                  # 嵌入模型
```

**别用多模型聚合网关的 `auto`**：实测它会随机路由到思维链模型（输出带 "The user wants me to..." 前缀，直接破坏 JSON 解析）和坏节点（间歇 502）。固定一个能稳定输出裸 JSON 的非推理模型——本机实测 `agnes-3.0-flash` 3/3 成功、1.7–10.5s、JSON 3/3，才固定下来。嵌入调用不受此限。

无论面板还是 `.env`，换端点都是**零前端改动**——接入点只在后端 `services/llm.py` 一个文件里。

## 识别能力（诚实口径）

四层基准脚本在 `scripts/bench_*.py`，数据本地跑（gitignored）：

| 基准 | 口径 | 数字 |
|---|---|---|
| 中文教材正文汉字 | 与 PDF 文本层比对 | recall 1.0000，order 0.9956 |
| arXiv 论文公式 | 4 篇 `.tex` 真值 | token F1 0.9229 |
| 干净公式图 | im2latex-100K | token F1 0.9669 |
| 中文教材公式语义 | AlJabr-1 源码 | token F1 0.876（含中文标注 0.648） |
| 定理环境识别 | AlJabr-1 源码 1155 环境 | F1 0.927（proof 0.901） |

**99% 只在「正文汉字」口径成立**；公式语义 exact 还远没到（等价写法计入失分），别跨口径宣称整体 99%。已知短板：英文论文上版面模型几乎圈不出 formula region（泛化未修）、texify 不认中文标注、含中文公式需人审。

## 项目结构

```
backend/
  routers/          REST 端点（页面、图谱、候选、ai_flow、回收站…）
  services/         llm.py（唯一 LLM 接入点）、env_service.py（定理环境）、
                    layout.py（版面缓存）
  models/           本地权重（gitignored）。公式识别的 texify 权重需手动
                    下载一次：HF_ENDPOINT=https://hf-mirror.com huggingface-cli
                    download vikp/texify --local-dir backend/models/texify
                    （625MB，缺权重时公式 OCR 启动报错，其余功能不受影响）
scripts/            smoke.py 验收 + bench_* 四层基准
docs/sop/           内部过程文档（架构决策、诊断记录）
```

## 状态

个人项目，Windows 环境开发（`start.ps1`）。Linux/mac 按上面手动两条命令跑。中文界面为主，i18n 骨架已备 zh/en。
