# Xử lý sự cố

Bắt đầu bằng hai việc:

1. Xem trạng thái: `curl -s -X POST http://localhost:54535/api/teams_bot/status -H 'Content-Type: application/json' -d '{}'`.
2. Xem log: `tail -50 ~/.cache/enconvo/logs/teams_bot.log`.

| Hiện tượng | Nguyên nhân thường gặp | Cách sửa |
|---|---|---|
| Start báo `Microsoft sign-in for the bot failed` | App Secret sai hoặc hết hạn, hoặc Tenant ID sai | Tạo secret mới trong Entra ID, cập nhật Settings, rồi chạy lại Start |
| Start báo `Port … is already in use` | Một chương trình khác (ví dụ Hermes) đang giữ cổng | Tắt chương trình đó, hoặc đổi Port và đổi đích của tunnel theo |
| `publicCheck.reachable: false`, thông báo "another bot instance" | Public URL đang tới một tiến trình cũ hoặc một máy khác | Kiểm tra đích của tunnel hoặc proxy, tắt bot ở máy kia |
| Teams không có phản hồi, log không có dòng mới | Messaging endpoint trên Azure sai, hoặc tunnel không chạy | Kiểm tra `<Public URL>/healthz` từ ngoài; đối chiếu endpoint trên Azure với dòng Start in ra |
| Log ghi `Rejected a request without a valid Bot Framework token` | Yêu cầu không đến từ Microsoft, hoặc App ID trong Settings khác App ID của bot | Kiểm tra App ID. Nếu chỉ thấy yêu cầu lạ thì bỏ qua: bot đã chặn đúng |
| Bot gửi "Bot này chưa cho phép bạn dùng…" | Người gửi chưa có trong Allowed users | Thêm mã được hiện vào Allowed users, rồi chạy lại Start |
| Trong nhóm hoặc channel, bot không trả lời | Tin thiếu @mention, hoặc người gửi chưa được phép (bot im lặng trong nhóm) | @mention bot; kiểm tra Allowed users; xem log dòng `Refused` |
| Bot trả lời "⚠️ Không gọi được agent…" | Agent bị tạm dừng, đã bị xóa, hoặc chưa cấu hình model | Chạy `/agents` để xem agent còn dùng được; kiểm tra agent trong Enconvo |
| Bot không chạy lại sau khi khởi động lại Enconvo | Hook khởi động gặp lỗi | Xem log dòng `Starting the Teams bot at launch failed`, rồi chạy Start bằng tay |
| `tunnel.state: retrying` | SSH tới máy chủ lỗi: chưa có khóa, sai host, hoặc cổng trên máy chủ đang bận | Chạy thử `ssh -N -R localhost:3978:127.0.0.1:3978 <host>` để xem lỗi cụ thể |
