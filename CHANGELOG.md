# Changelog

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
