# Tạo Azure Bot và cài bot vào Teams

Cần làm một lần cho mỗi bot. Mất khoảng 15–20 phút nếu tài khoản có quyền tạo tài nguyên Azure. Nếu công ty chặn tải ứng dụng tự làm (custom app) lên Teams, cần thêm thời gian chờ quản trị viên duyệt.

> Đã có bot (ví dụ bot đang dùng với Hermes Agent)? Dùng lại App ID, App Secret và Tenant ID của bot đó, rồi bỏ qua tới [bước 4](#4-đặt-messaging-endpoint).

## 1. Đăng ký ứng dụng trong Microsoft Entra ID

1. Mở [Azure Portal](https://portal.azure.com), vào **Microsoft Entra ID → App registrations → New registration**.
2. Đặt tên, ví dụ `enconvo-teams-bot`. Ở **Supported account types**, chọn **Single tenant** (chỉ tổ chức của bạn).
3. Bấm **Register**. Ghi lại:
   - **Application (client) ID**: đây là **App ID**.
   - **Directory (tenant) ID**: đây là **Tenant ID**.
4. Vào **Certificates & secrets → New client secret**, chọn thời hạn, rồi bấm **Add**. Chép ngay cột **Value**: đây là **App Secret**, và nó chỉ hiện một lần.

> Ghi nhớ ngày hết hạn của secret. Khi secret hết hạn, bot ngừng gửi được câu trả lời. Lúc đó lệnh **Start Teams Bot** sẽ báo lỗi đăng nhập Microsoft.

## 2. Tạo Azure Bot

1. Trong Azure Portal, chọn **Create a resource**, tìm **Azure Bot**, rồi bấm **Create**.
2. Điền **Bot handle** (tên duy nhất), chọn Subscription và Resource group. Ở **Pricing tier**, chọn **F0 (Free)**. Gói miễn phí đủ dùng cho tin nhắn Teams.
3. Ở **Type of App**, chọn **Single Tenant**. Ở **Creation type**, chọn **Use existing app registration**, rồi điền App ID và Tenant ID từ bước 1.
4. Bấm **Review + create → Create**.

## 3. Bật kênh Microsoft Teams

Mở Azure Bot vừa tạo. Vào **Channels → Microsoft Teams**, đồng ý điều khoản, rồi bấm **Apply**.

## 4. Đặt Messaging endpoint

1. Chuẩn bị một địa chỉ HTTPS công khai tới bot ([public-url.md](public-url.md)).
2. Trong Azure Bot, vào **Configuration → Messaging endpoint**, điền:

   ```
   https://<địa chỉ công khai>/api/messages
   ```

3. Bấm **Apply**.

Sau khi điền **Public URL** trong Settings của plugin, lệnh **Start Teams Bot** in ra đúng địa chỉ này. Lệnh cũng cho biết địa chỉ đó có tới đúng bot đang chạy không.

## 5. Cài bot vào Teams

1. Tạo gói ứng dụng Teams từ thư mục repo:

   ```sh
   npm run teams-app -- --app-id <App ID> --name "Kim" --developer "Tên công ty"
   ```

   Lệnh tạo ra file `teams-app-Kim.zip`. Mặc định, gói này xin quyền **RSC** (quyền đọc mọi tin trong nhóm hoặc channel mà bot được thêm vào). Nhờ quyền này, bot dùng được các tin không @mention làm ngữ cảnh ([conversations.md](conversations.md)). Không muốn xin quyền này thì thêm `--no-rsc`.
2. Trong Teams, vào **Apps → Manage your apps → Upload an app → Upload a custom app**, rồi chọn file zip vừa tạo.
   - Không thấy nút này nghĩa là công ty chặn custom app. Nhờ quản trị viên tải gói lên trong **Teams Admin Center → Teams apps → Manage apps → Upload new app**, hoặc mở quyền cho bạn.
   - Quyền RSC còn phụ thuộc cài đặt đồng ý (consent) của tổ chức. Quản trị viên có thể phải cho phép.
3. Mở bot và nhắn thử. Muốn dùng trong group chat hoặc channel, thêm bot vào group chat hoặc team đó.

Khi muốn cập nhật gói ứng dụng (đổi tên, thêm quyền), tăng `version` trong `teams-app/manifest.json`, tạo lại gói, rồi tải lên lại.

## 6. Lấy mã người dùng cho Allowed users

Có hai cách:

- Nhắn 1-1 cho bot. Nếu chưa được phép, bot gửi lại mã của bạn. Chép mã đó vào **Allowed users**, rồi chạy lại **Start Teams Bot**.
- Vào **Microsoft Entra ID → Users**, chọn người dùng, rồi chép cột **Object ID**.
