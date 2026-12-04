---
title: 'Codebase research: định tuyến hội thoại Teams và Project của Enconvo'
type: codebase
ask: |-
  Nghiên cứu tính năng gắn channel hay group chat của Teams vào một Project của Enconvo.
repository: '/home/tuanhv/PERSONAL/dept-proj/enconvo-teams-bot'
commit: '58db4a4c864b2ca87fc9768f17fde6a18679ba81'
branch: 'develop'
status: complete
validation: 'normal'
claims: {"disputed": 1, "verified": 14}
created: '2026-12-04'
updated: '2026-12-04'
---

# Codebase research: định tuyến hội thoại Teams và Project của Enconvo

Tài liệu này mô tả code và API **đang có**, không đề xuất thay đổi. Người đọc: bước lập kế hoạch tính năng, và người cần kiểm một nhận định.

## Questions

1. (how) Tin nhắn Teams (1:1, group chat, thread trong channel) đi từ lúc nhận đến lúc gọi agent Enconvo thế nào? Agent nào trả lời được chọn ra sao?
2. (how) Một hội thoại Teams được nối với chat session của Enconvo thế nào?
3. (where) Trạng thái và cài đặt cho từng hội thoại nằm ở đâu, theo cấu trúc nào?
4. (how) Lệnh gõ trong chat Teams được nhận diện và xử lý thế nào?
5. (how) Các luồng trên được kiểm thử thế nào?
6. Enconvo có route nào cho Project (lấy id, gửi tin vào chat của Project, nhận trả lời)?
7. `im_channels` của Enconvo nối một cuộc chat IM với agent hoặc Project thế nào?

Câu 1–5 trả lời từ code ở commit `58db4a4`. Câu 6–7 trả lời từ API Enconvo đang chạy (`chat_with_ai` 1.4.543) và docs.enconvo.ai, truy cập ngày 2026-12-04. Câu 1–5 lấy từ kết quả dò code. Kết quả này đã có số dòng nên em bỏ bước phân tích riêng. Một agent kiểm chứng đã mở lại 10 nhận định quan trọng nhất (ref 6–15).

## 1. Từ lúc nhận tin đến lúc gọi agent

- `onRequest` nhận `POST /api/messages`, kiểm token Bot Framework, trả 200 ngay, rồi xếp tin vào hàng đợi riêng của hội thoại: `src/lib/server.ts:529 (onRequest) @ 58db4a4`, `src/lib/server.ts:518 (enqueue) @ 58db4a4`.
- `handleMessage` chạy lần lượt: kiểm tenant, lưu tin vào kho, kiểm tin có gửi cho bot không, kiểm Allowed users, xử lý lệnh, đọc bù group chat, ghép prompt, rồi `runTurn`: `src/lib/server.ts:259 (handleMessage) @ 58db4a4`.
- **Chọn agent** [ref 6, verified]: dùng `chosenAgent` của hội thoại nếu agent đó nằm trong `allowedAgents` (hoặc danh sách rỗng). Nếu không, dùng `config.boundAgent`, mặc định `agent|main`: `src/lib/server.ts:147 (effectiveAgent) @ 58db4a4`, `src/lib/config.ts:81 (configFrom) @ 58db4a4`.
- **Gọi Enconvo** [ref 8, verified]: `sendTurn` gọi `agent/call` với `sessionId` đã lưu. Với chat mới, nó gọi với `agentId`, `title`, `instructions`. Khi agent đang chờ câu trả lời, nó gọi `agent/call/answer`. Code không truyền `projectId` ở đâu cả: `src/lib/agent.ts:284 (sendTurn) @ 58db4a4`.
- `settle` chờ kết quả bằng `agent/call/read`, tối đa 30 phút: `src/lib/agent.ts:143 (settle) @ 58db4a4`.

## 2. Nối hội thoại Teams với chat Enconvo

- **Khoá hội thoại** [ref 7, verified]: là `activity.conversation.id`. Một chat 1:1 hoặc cả group chat là một khoá. Mỗi thread trong channel có khoá riêng, vì id mang `;messageid=<root>`: `src/lib/teams.ts:67 (conversationKey) @ 58db4a4`.
- **Khi nào mở chat mới** [ref 9, verified]: khi đổi agent, khi nghỉ lâu hơn `sessionIdleHours`, khi gõ `/new`, hoặc khi Enconvo mất chat cũ: `src/lib/agent.ts:167 (planSession) @ 58db4a4`. Trường hợp mất chat: `runTurn` gọi lại `resetSession(key, "chatGone")` và thử thêm một lần: `src/lib/agent.ts:306 (runTurn) @ 58db4a4`.
- Sau mỗi lượt, `runTurn` lưu `sessionId`, `agent`, `lastActiveAt`, câu hỏi đang mở và `contextFromId`: `src/lib/agent.ts:306 (runTurn) @ 58db4a4`.

## 3. Nơi lưu trạng thái và cài đặt

- **SQLite** `~/.config/enconvo/teams_bot/teams.db`, đối tượng `Store` giữ trên `globalThis["__enconvo_teams_bot_store_v3__"]`: `src/lib/archive.ts:35 (getStore) @ 58db4a4`, `src/lib/config.ts:15 (DATA_DIR) @ 58db4a4`.
- **Bảng `conversations`**: `key` (khoá chính), `kind`, `name`, `chat_id`, `team_group_id`, `thread_root_id`, `state` (JSON), `updated_at`: `src/lib/store.ts:123 (SCHEMA) @ 58db4a4`.
- **Trạng thái từng hội thoại** [ref 10, verified]: JSON trong `conversations.state`, kiểu `ConversationState`. Kiểu này có `chosenAgent`, `sessionId`, `agent`, `lastActiveAt`, các trường `openQuestion*`, `contextFromId`, các trường `gap*`: `src/lib/store.ts:17 (ConversationState) @ 58db4a4`.
- **Cài đặt plugin** [ref 13, verified]: đọc bằng `CommandManageUtils.loadCommandConfig` với khoá `teams_bot|teams_bot`. `bound_agent`, `allowed_agents`, `allowed_users` là cài đặt chung cho mọi hội thoại. Agent riêng của một hội thoại nằm ở `chosenAgent`: `src/lib/config.ts:58 (loadConfig) @ 58db4a4`, `package.json:21 (preferences) @ 58db4a4`.

## 4. Lệnh trong chat

- **Nhận diện** [ref 11, verified]: `parseCommand` nhận `/help`, `/new` (hoặc `/reset`), `/status`, `/agents`, `/agent <đối số>`. Regex không phân biệt hoa thường. `/agent` không đối số thành `/agents`: `src/lib/teams.ts:207 (parseCommand) @ 58db4a4`.
- **Thứ tự** [ref 12, verified]: lệnh chạy sau bước kiểm tin có gửi cho bot không và bước kiểm Allowed users, trước mọi lượt gọi agent: `src/lib/server.ts:296 (handleMessage) @ 58db4a4`.
- `runCommand` xử lý từng lệnh. `/agent` gọi `chooseAgent` và lưu `chosenAgent` cho hội thoại: `src/lib/server.ts:172 (runCommand) @ 58db4a4`.
- Teams app khai báo cùng 5 lệnh cho các phạm vi personal, groupChat và team: `teams-app/manifest.json:26 (commandLists) @ 58db4a4`.

## 5. Kiểm thử

- Các điểm thay thế phụ thuộc (seam): `setTransport` (`src/lib/server.ts:73 (setTransport) @ 58db4a4`), `setDeps` (`src/lib/server.ts:85 (setDeps) @ 58db4a4`), `setStoreProvider` (`src/lib/agent.ts:54 (setStoreProvider) @ 58db4a4`), `setEventsFile` (`src/lib/events.ts:23 (setEventsFile) @ 58db4a4`).
- `setAgentRouteCaller` [ref 14, **disputed**]: chỉ thay 4 route `agent/call`, `agent/call/read`, `agent/call/answer`, `im_channels/agent_list_dropdown`. Nhận định ban đầu là "mọi lời gọi Local API". Nhận định này sai: `embeddings/embed` và `config/set` gọi thẳng `NativeAPI.localApi`. Xem `src/lib/agent.ts:117 (setAgentRouteCaller) @ 58db4a4`, `src/lib/archive.ts:300 (embed) @ 58db4a4`, `src/api/start.ts:12 (main) @ 58db4a4`.
- Test trọn luồng chạy `handleMessage` thật: `test/flow.test.ts:59 (harness) @ 58db4a4`.
- **Thiếu** [ref 15, verified]: chưa có test trọn luồng nào cho thread trong channel. Fixture tin nhắn chỉ nhận `groupChat` hoặc `personal`: `test/flow.test.ts:199 (message) @ 58db4a4`.

## 6. Route Project của Enconvo

Nguồn: `api_schema` đang chạy và docs.enconvo.ai, truy cập 2026-12-04.

- [ref 1, verified] `chat_with_ai/project`, `chat_with_ai/project_chat`, `chat_with_ai/hub` chỉ hiện là "Router for …", không có tham số. Các route con (ví dụ `project/here`, `project/members`, `project_chat/turn`, `hub/message`) có file trong bundle nhưng `api_schema` không liệt kê. Vì vậy chúng không có hợp đồng công khai (public contract). Docs cũng cảnh báo "route parameters can change as extensions evolve" (advanced/cli-local-api).
- [ref 2, verified] `agent/call` chỉ nhận `projectId` khi có `handoff`. Lời gọi handoff không chờ trả lời. Không có handoff thì chat mới nằm trong Project của bên gọi. `agent/call` vẫn có thể tiếp tục một chat cũ qua `sessionId`.
- [ref 5, verified] `chat_with_ai/agenda/item` (capture) nhận `projectId`, ghi việc vào Todos của Project. Nó có thể bắt đầu việc trong một chat riêng (`start: "new"`).
- [ref 4, verified] Docs nói một Automation có hành động **Add to Ideas** biến tin Discord hoặc Telegram thành idea trên Board của Project (ai/projects, mục "Add an idea").
- `agent/session/list` trả về Project của từng chat đang chạy. `agent/session/new` không có tham số Project.
- Không tìm thấy route công khai nào liệt kê Project kèm id. Đã dò các tiền tố `chat_with_ai`, `search/project`, `agent/session`, `agent/team` và docs.

## 7. `im_channels` của Enconvo

- [ref 3, verified] Mỗi kênh (bot Telegram hoặc Discord) gắn với đúng một agent qua `bound_agent`. Không route nào nhận Project.
- Docs (integrations/messaging, "Sessions and replies"): mỗi cuộc hội thoại đến có chat session riêng với agent được gắn. Lệnh `/new`, `/stop` điều khiển hội thoại. Đổi agent được gắn sẽ khởi động lại kênh.
- Tin đến khi agent đang chạy được "steer" vào lượt đang chạy. Khi rảnh, tin mở lượt mới (skill `im_channels`).

## Where the answers meet

- `sendTurn` (`src/lib/agent.ts:284 (sendTurn) @ 58db4a4`) là điểm duy nhất plugin gọi `agent/call` (câu 1, 2). Đây là nơi tham số của `agent/call` (câu 6) đi vào.
- `ConversationState` (`src/lib/store.ts:17 (ConversationState) @ 58db4a4`) giữ cả agent đã chọn (câu 1, 4) và session (câu 2).

## Thử nghiệm ngày 2026-12-04 (bổ sung sau)

Em gọi thẳng Local API qua HTTP `localhost:54535`, không thuộc Project nào, giống như plugin gọi.

- [ref 16, verified] `agent/session/new` bỏ qua `projectId`: chat tạo ra có `projectId: null`.
- [ref 17, verified] Route nội bộ `search/create_chat_session` nhận `projectId`. Đây là route mà `agent/call` dùng bên trong (bundle `agent/call/index.js`). Chat tạo ra thuộc Project: `search/project/get_context` trả về `enconvo-teams-bot`.
- [ref 18, verified] `agent/call` với `sessionId` của chat đó, `wait: true`, trả về `{"status":"done","answer":"OK-TEAMS-PROJECT"}`. Sau lượt trả lời, chat vẫn thuộc Project.
- [ref 19, verified] `search/project/list` liệt kê Project kèm `id` và `title`.
- Các route `search/*` không có trong `api_schema` nên chưa có tài liệu công khai, và có thể đổi khi Enconvo cập nhật.

Câu hỏi mở số 1 đã được trả lời theo hướng khác. Plugin không cần mượn chat Lead: nó tự tạo được chat riêng trong Project.

## Open questions

- `agent/call` có nhận `sessionId` của chat Lead trong Project mà nó không tạo ra không? Nếu có, trả lời có hiện trong chat của Project không? Chưa thử, vì thử sẽ đăng tin vào một chat thật.
- Có cách công khai nào lấy danh sách Project và id không, hay chỉ người dùng dán id vào? Chưa tìm thấy route nào.

## Prior documents

Không có tài liệu nghiên cứu hay ADR nào trước đó trong repo.
