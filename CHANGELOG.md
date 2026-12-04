# Changelog

## 1.3.1 — 2026-12-04

- **Nhật ký đo lường `events.jsonl`** (cạnh `teams.db`): mỗi lượt trả lời ghi một dòng gồm thời gian (tổng, đọc bù, agent), kết quả hoặc lỗi kèm lý do, chat tiếp tục hay mở mới và vì sao, có tóm tắt chat cũ không, số tin chưa thấy và số tin không vừa prompt, kết quả đọc bù, số dòng ghi chú, độ dài prompt và câu trả lời. Lệnh `/…`, mỗi lần agent gọi `teams_bot/history` và reaction cũng được ghi. File không chứa nội dung tin nhắn; quá 20 MB thì xoay vòng sang `events.jsonl.1`. Xem `docs/development.md`.
- Lượt trả lời mà gửi về Teams bị lỗi vẫn được ghi, đánh dấu `reply_failed`, để đếm được những lần người dùng không nhận được gì.
- **Reaction không còn bị bỏ qua:** reaction thêm hay bỏ trên một tin (kể cả câu trả lời của bot) được ghi vào nhật ký đo lường, thay cho dòng "Ignored a messageReaction activity" trong log.

## 1.3.0 — 2026-12-04

- **Group chat: Teams gửi cả tin không @mention.** Gói đã khai báo `ChatMessage.Read.Chat` từ trước; điều còn thiếu là app phải được cài lại (hoặc gỡ rồi thêm lại) trong đúng nhóm và chủ nhóm đồng ý quyền, đúng điều kiện Microsoft nêu. Sau khi tạo lại app ngày 2026-12-04, tin không @mention vào kho ngay khi gửi. Đọc bù qua Microsoft Graph (khi @mention và ở nền) giữ nguyên, giờ là lưới an toàn cho tin tới lúc máy tắt, máy ngủ, tunnel đứt và tin có trước khi cài bot. Tài liệu sửa lại theo hành vi này.
- **Đọc bù tin group chat ở nền.** Ngoài lúc được @mention, bot tự đọc các tin nó bỏ lỡ qua Microsoft Graph: khi bot khởi động, khi máy vừa thức dậy, và phần còn lại của khoảng trống dài hơn một lần đọc, kể cả đoạn vừa đọc dở lúc @mention (mỗi 60 giây một đoạn). Tin đọc bù chỉ vào kho; bot không trả lời các @mention bị lỡ và không gửi gì vào Teams. Nhóm có lần đọc lỗi liên tiếp được tạm để yên 5 phút, gấp đôi sau mỗi lần, tối đa 1 giờ một lần, để nhóm khác vẫn được đọc. Cần Tenant ID.
- **Setting mới Auto-fetch group chat context** (mặc định bật): tắt thì bot không đọc bù tin group chat, cả lúc được @mention lẫn ở nền; agent chỉ thấy những tin Teams gửi tới. Agent vẫn tải được tin cũ hơn khi tìm bằng `load_from_teams: true`, vì đường đó chỉ do **Messages to fetch from Teams** quyết định.
- **Messages to fetch from Teams** giờ là số tin tối đa **mỗi lần** đọc (tối đa 200; 0 = không đọc), dùng cho cả đọc bù lẫn tải tin cũ khi tìm.
- **Tìm lịch sử chỉ trong cuộc trò chuyện hiện tại:** route `teams_bot/history` bắt buộc `conversation`, trả `mode: "refused"` kèm `note` khi thiếu hoặc khi tên khớp nhiều cuộc trò chuyện; `around_id` phải là tin của chính cuộc trò chuyện đó. Đây là chặn mềm: agent vẫn truyền được key của cuộc trò chuyện khác.
- **Prompt rõ hơn:** khối tin chưa thấy và khối tóm tắt chat cũ được bọc trong dấu rào riêng và ghi rõ là dữ liệu tham khảo, không phải chỉ dẫn. Mở chat mới do hết giờ idle, do chat cũ không còn hoặc do `/agent` thì agent được đưa lại khoảng 4.000 ký tự tin gần nhất, gồm cả lời bot; `/new` thì không. Khi còn tin chưa đưa vào prompt, agent được báo và biết tìm bằng `teams_bot/history`; lần đọc bù chỉ gặp lại tin đã có trong kho thì không báo thiếu.
- **Câu hỏi mở trong group chat:** câu trả lời đi kèm tên người viết và các tin bot chưa thấy; nếu người khác trả lời, agent được nhắc đó không phải người được hỏi; bot chỉ chọn theo số khi tin chỉ gồm đúng một con số. `/status` và các lệnh không còn chờ đọc tin từ Teams trước khi trả lời.

## 1.2.0 — 2026-12-04

- **Group chat: đọc tin bỏ lỡ khi được @mention.** Lúc đó Teams chỉ gửi cho bot tin @mention trong group chat, dù quyền RSC đã khai báo trong gói (xem 1.3.0: cài lại app thì Teams gửi đủ tin). Mỗi khi được @mention, bot đọc qua Microsoft Graph các tin nó chưa có (tới tin gần nhất của một người đã có trong kho) và lưu lại, nên agent thấy được cả các tin không @mention. Setting mới **Messages to fetch from Teams** (mặc định 50, 0 = tắt). Cần Tenant ID.
- **Tải tin cũ hơn khi tìm:** route `teams_bot/history` có `load_from_teams` để agent tải tin group chat cũ hơn những gì kho đang có, rồi tìm; kết quả có `more_in_teams`.
- **Thứ tự theo giờ gửi:** `history` khi duyệt và khi xem quanh một tin (`around_id`) sắp theo giờ gửi, vì tin đọc bù được lưu sau. Giờ trong kho được đưa về một dạng (mili giây, UTC); kho của 1.1 được chuyển tự động khi mở.

## 1.1.1 — 2026-12-04

- `/status` trong group chat và channel có thêm dòng **Đọc mọi tin**: bot dùng Microsoft Graph thử đọc tin ở đó bằng tài khoản của nó, để biết quyền RSC đã thực sự được cấp chưa.

## 1.1.0 — 2026-12-04

- **Kho tin SQLite** (`teams.db`, dùng `node:sqlite` có sẵn trong Enconvo): lưu mọi tin bot nhận được (kể cả không @mention), tin bot trả lời, file, và liên kết cuộc trò chuyện với chat agent. `conversations.json` của 1.0 được chuyển sang tự động.
- **Ngữ cảnh:** khi được @mention trong nhóm hoặc channel, agent nhận các tin nó chưa thấy từ lần trả lời trước (tối đa khoảng 8.000 ký tự). Bỏ setting *Context messages* và bộ đệm 20 tin.
- **Tìm kiếm:** route `teams_bot/history` tìm theo từ khóa (FTS5, có dấu hay không dấu, `đ` = `d`, một phần của từ) và theo nghĩa (embedding của Enconvo, chạy nền), gộp xếp hạng chung; lọc theo nơi chat, người gửi, ngày; `around_id` xem tin xung quanh. Route `teams_bot/conversations`. Skill `teams_bot` hướng dẫn agent dùng kho.
- **Sửa và xóa trên Teams:** tin sửa được cập nhật; tin xóa bị xóa nội dung, dữ liệu gốc và file khỏi kho.
- **File:** tải file trong chat 1-1 và ảnh dán vào tin (tối đa 50 MB), đưa cho agent đọc qua `context_files`; file trong nhóm và channel (SharePoint) chỉ lưu tên và link. Gói ứng dụng Teams bật `supportsFiles`.
- **Gói ứng dụng Teams** lên manifest 1.31 và khai báo `supportsChannelFeatures: tier1`, vì Teams báo lỗi khi tải lên gói thiếu cờ này. Bot dùng được cả trong channel riêng tư và channel chia sẻ khi được thêm vào đó. Icon viền mẫu đổi thành hình trắng trên nền trong suốt, vì Developer Portal từ chối icon cũ.
- **Thời hạn lưu:** setting *Keep messages (days)* (mặc định giữ mãi) và *Keep files (days)* (mặc định 90).
- `/status` cho biết số tin đã lưu. Tên team và channel được tra qua Bot Connector khi Teams không gửi kèm.

## 1.0.1 — 2026-12-04

- Trong group chat và channel, tin chỉ có @mention bot (không viết gì thêm) giờ được trả lời: agent xử lý các tin ngữ cảnh trước đó, hoặc chào lại. Trước đây bot im lặng.

## 1.0.0 — 2026-12-03

- Bot Teams cho Enconvo: nhận tin qua `POST /api/messages`, kiểm tra JWT của Bot Framework và Entra ID, trả lời qua Bot Connector API.
- Chọn agent: Default agent, Allowed agents; trong Teams có lệnh `/agents` và `/agent <số|tên>` cho từng cuộc trò chuyện.
- Ngữ cảnh theo nơi chat: chat 1-1, group chat (tin ghi kèm tên người gửi), mỗi thread channel là một chat riêng.
- @mention: chỉ trả lời khi được @mention trong nhóm (có thể tắt). Có quyền RSC thì tin không @mention được giữ làm ngữ cảnh (Context messages).
- Bỏ @mention của bot nhưng giữ @mention người khác; tin trích dẫn chuyển thành dòng `>`.
- `/new`, `/status`, `/help`; tự bắt đầu chat mới sau số giờ không dùng (New chat after idle hours).
- Public URL: in ra messaging endpoint và kiểm tra địa chỉ tới đúng bot đang chạy (`/healthz` kèm mã phiên chạy).
- SSH ngược (không bắt buộc), tự nối lại.
- Trong nhóm, người chưa được phép bị bỏ qua mà không trả lời; trong chat 1-1, bot gửi lại mã của người đó.
- Mẫu gói ứng dụng Teams và script `npm run teams-app`.
- Kiểm thử cho phần đọc activity Teams.

## 0.1.0 — 2026-12-03

- Bản đầu: một agent, chat 1-1, kiểm tra JWT, Allowed users.
