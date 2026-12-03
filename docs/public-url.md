# Địa chỉ công khai (Public URL)

Teams gửi mọi tin nhắn tới **messaging endpoint** đặt trên Azure Bot, ví dụ `https://bot.example.com/api/messages`. Microsoft đòi hỏi địa chỉ này phải là HTTPS và truy cập được từ internet.

Plugin **không cố định địa chỉ nào trong mã**:

- Plugin chỉ lắng nghe trên máy, ở **Listen address:Port** (mặc định `127.0.0.1:3978`).
- Bạn chọn cách đưa cổng đó ra internet, rồi điền địa chỉ vào ô **Public URL**.
- Lệnh **Start Teams Bot** in ra messaging endpoint cần đặt trên Azure Bot. Lệnh cũng gọi `GET <Public URL>/healthz` và so mã phiên chạy, để biết địa chỉ có tới **đúng bot đang chạy** không. Nếu địa chỉ dẫn tới một bot khác (tiến trình cũ hoặc máy khác), lệnh báo lỗi.

Có 3 cách thường dùng. Chọn một:

## Cách 1: Cloudflare Tunnel (khuyên dùng)

Không cần mở cổng trên router, và có sẵn HTTPS.

```sh
cloudflared tunnel login
cloudflared tunnel create enconvo-teams-bot
cloudflared tunnel route dns enconvo-teams-bot bot.example.com
cloudflared tunnel run --url http://127.0.0.1:3978 enconvo-teams-bot
```

Nếu tunnel được quản lý trên trang Cloudflare (Zero Trust → Networks → Tunnels), thêm một **Public hostname** trỏ tới service `http://localhost:3978`.

Public URL: `https://bot.example.com`

## Cách 2: Reverse proxy có sẵn (Nginx, Caddy, Nginx Proxy Manager…)

Trỏ một tên miền HTTPS tới `http://<máy chạy Enconvo>:3978`. Nếu proxy nằm trên máy khác, đặt **Listen address** thành địa chỉ mạng nội bộ của máy chạy Enconvo, hoặc `0.0.0.0` (mọi mạng của máy). Chỉ làm vậy khi mạng đó đáng tin. Plugin vẫn kiểm tra chữ ký Microsoft trên mọi yêu cầu.

## Cách 3: SSH ngược tới một máy chủ có sẵn địa chỉ

Dùng khi máy chạy Enconvo (ví dụ một chiếc Mac) không nhận được kết nối từ ngoài vào, nhưng SSH được tới một máy chủ đã có địa chỉ công khai. Trên máy chủ đó, địa chỉ công khai trỏ tới `localhost:3978`.

1. Kiểm tra `ssh <host>` chạy được mà không phải nhập mật khẩu: dùng khóa SSH khai báo trong `~/.ssh/config`.
2. Trong Settings, điền **Reverse SSH host** = `<host>` và **Server port** = cổng trên máy chủ (mặc định `3978`).
3. Chạy **Start Teams Bot**. Plugin tự giữ lệnh `ssh -N -R localhost:<Server port>:127.0.0.1:<Port> <host>`. Khi đường SSH bị rớt, plugin tự nối lại, chờ từ 5 tới 60 giây giữa các lần thử.

Trạng thái đường SSH nằm trong trường `tunnel` của route `teams_bot/status`.

## Nhiều máy hoặc đổi máy

- **Mỗi Azure Bot chỉ có một messaging endpoint.** Vì vậy cùng một bot chỉ chạy được trên một máy tại một thời điểm.
- **Đổi máy:**
  1. Cài plugin trên máy mới và điền Settings.
  2. Đưa cổng của máy mới ra internet.
  3. Đặt Public URL mới, chạy **Start Teams Bot**, rồi sửa messaging endpoint trên Azure Bot theo địa chỉ lệnh in ra.
  4. Chạy **Stop Teams Bot** trên máy cũ.

  Nếu giữ nguyên tên miền và chỉ đổi đích của tunnel hoặc proxy sang máy mới, thì không cần sửa Azure.
- **Chạy song song hai máy** (ví dụ một bot cá nhân và một bot của nhóm): tạo hai Azure Bot. Mỗi bot có App ID, Public URL và gói ứng dụng Teams riêng. Trong Teams sẽ thấy hai bot khác nhau.
