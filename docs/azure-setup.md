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

Gói ứng dụng Teams là một file zip gồm `manifest.json` và 2 icon. Gói **không chứa bí mật**: chỉ có App ID (mã công khai), tên bot, tên người phát triển và danh sách quyền. App Secret chỉ nằm trong Settings của plugin. Mỗi Azure Bot cần gói riêng, vì gói gắn với App ID; repo chỉ chứa mẫu (`teams-app/`) và lệnh tạo gói, không chứa gói của ai.

1. Tạo gói từ thư mục repo:

   ```sh
   npm install
   npm run teams-app -- --app-id <App ID> --name "Kim" --developer "Tên công ty"
   ```

   | Tham số | Ý nghĩa |
   |---|---|
   | `--app-id` | App ID của Azure Bot (bắt buộc). Cũng là mã của ứng dụng Teams |
   | `--name` | Tên bot hiện trong Teams |
   | `--developer` | Tên người hoặc công ty phát triển |
   | `--app-version` | Phiên bản gói. Mặc định là phiên bản plugin. Teams chỉ nhận cập nhật khi số này **lớn hơn** bản đang cài |
   | `--no-rsc` | Không xin quyền RSC (xem dưới) |

   Lệnh tạo ra file `teams-app-Kim.zip`.

   Mặc định, gói xin hai quyền **RSC** (quyền đọc mọi tin ở nơi có bot, chỉ ở đó, không phải toàn công ty). Nhờ RSC, bot nhận và dùng được cả tin không @mention ([conversations.md](conversations.md)); quyền khai báo trong gói chỉ có hiệu lực ở nơi app được **cài lại** sau khi có quyền và chủ nhóm đồng ý:

   | Quyền | Cho phép đọc mọi tin trong |
   |---|---|
   | `ChannelMessage.Read.Group` | Channel của team có bot |
   | `ChatMessage.Read.Chat` | Group chat có bot |

   Thiếu quyền nào thì nơi đó bot chỉ nhận tin @mention nó. Có quyền trong gói mà app chưa được cài lại ở nơi đó thì cũng vậy: Teams vẫn chỉ gửi tin @mention, và đọc qua Graph bị từ chối (dòng **Đọc mọi tin: không** trong `/status`). Cài lại, hoặc gỡ bot rồi thêm lại và đồng ý quyền, thì Teams gửi mọi tin trong group chat. Đọc bù qua Microsoft Graph khi được @mention và ở nền vẫn giữ, để che tin tới lúc máy tắt, máy ngủ, tunnel đứt và tin có trước khi cài bot.
2. Tải gói lên Teams:
   - **Lần đầu:** **Apps → Manage your apps → Upload an app → Upload a custom app**, chọn file zip.
   - **Cập nhật** (cùng App ID, ví dụ thêm quyền): **Apps → Manage your apps**, tìm bot, chọn **Update** và tải gói mới. Nhớ đặt `--app-version` cao hơn bản đang cài.
   - Không thấy nút tải lên nghĩa là công ty chặn custom app. Nhờ quản trị viên tải gói lên ở **Teams Admin Center → Teams apps → Manage apps → Upload new app**. Cách này còn giúp cả công ty thấy bot trong mục **Built for your org**, không ai phải tự tải file.
3. Thêm bot vào nơi cần dùng: mở bot để chat 1-1, hoặc thêm vào group chat hoặc team. Lúc thêm, Teams hỏi cấp quyền đọc tin (RSC): chọn đồng ý.
   - **Đã thêm bot từ trước khi gói có quyền RSC** (hoặc trước khi gói có thêm quyền mới): nơi đó chưa cấp quyền, nên chỉ nhận tin @mention. Gỡ bot khỏi group chat hoặc team rồi thêm lại — đây cũng là bước làm Teams gửi đủ tin trong group chat.
   - Quyền RSC còn phụ thuộc cài đặt của tổ chức; group chat và team là hai cài đặt riêng. Nếu channel đọc được mọi tin mà group chat không (hoặc ngược lại) dù gói có đủ quyền, nhờ quản trị viên bật cài đặt đồng ý RSC cho loại đó.
4. Kiểm tra: trong group chat hoặc channel, gõ `@Bot /status`. Dòng **Đọc mọi tin: có** nghĩa là quyền RSC đã được cấp ở đó — điều kiện Microsoft nêu để Teams gửi đủ tin; kiểm lại việc gửi đủ bằng kho tin ([conversations.md](conversations.md#kiểm-một-nhóm-có-đang-nhận-đủ-tin-không)). Dòng **không** kèm lý do nghĩa là chưa: làm lại bước 3, hoặc nhờ quản trị viên. Dòng này cần **Tenant ID** trong Settings.

**Đang dùng gói từ Hermes Agent:** gói của Hermes có thể chỉ có `ChannelMessage.Read.Group`. Tạo gói mới bằng lệnh trên với cùng App ID và tải lên dạng **Update** như bước 2, rồi làm theo bước 3.

## 6. Lấy mã người dùng cho Allowed users

Có hai cách:

- Nhắn 1-1 cho bot. Nếu chưa được phép, bot gửi lại mã của bạn. Chép mã đó vào **Allowed users**, rồi chạy lại **Start Teams Bot**.
- Vào **Microsoft Entra ID → Users**, chọn người dùng, rồi chép cột **Object ID**.
