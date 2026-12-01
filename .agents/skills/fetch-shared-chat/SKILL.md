---
name: fetch-shared-chat
description: >-
  抓取豆包等公开分享的对话链接，整理成带来源的对话稿。Use when 用户给出
  doubao.com/thread 链接，或提到豆包分享、Kimi、元宝、通义、DeepSeek、ChatGPT、Claude
  的分享对话、对话链接、把这段分享抓下来 — even if they only paste a share URL.
---

# 抓取分享对话

把一条公开的分享链接整理成对话稿。豆包分享页的正文嵌在 HTML 里，用脚本抽取。其他平台没有专用解析时，打开页面，按可见气泡逐字摘录。

## 豆包

链接形如 `https://www.doubao.com/thread/<id>`。在本技能目录执行：

```bash
node scripts/fetch-doubao-thread.mjs "https://www.doubao.com/thread/<id>"
```

脚本成功时，它的标准输出就是对话稿，直接交给用户。不要改写原文，不要补页上没有的轮次。

脚本失败时（非 200、没有 `message_snapshot`、分享失效），打开同一链接，从上到下读取气泡：靠右的是用户，长回复是豆包。页面上的轮次比脚本多时，保留脚本结果，把多出来的轮次按同样标题接在后面。

## 其他公开分享

Kimi、腾讯元宝、通义千问、DeepSeek、ChatGPT、Claude 等没有单独脚本。打开链接，只收录页面上实际出现的用户与助手轮次，套用下面的模板。遇到登录墙、验证码或已失效提示时停下来，说明原因，不要猜内容。

## 输出

```markdown
# 标题

- 来源：平台名
- 链接：原始 URL
- 分享时间：页面上有才写

## 用户

原文

## 平台名

原文
```

搜索摘要、参考资料数量、关键词若出现在回复里，保留在该轮开头。图片只记页面上的替代文字或说明，不另存文件。
