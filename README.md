# Enconvo Teams Bot

Plugin [Enconvo](https://enconvo.com) cho phép chat với các agent của Enconvo ngay trong Microsoft Teams: chat 1-1, group chat và thread trong channel.

```
Teams ──HTTPS──▶ Địa chỉ công khai (Cloudflare Tunnel, reverse proxy, SSH ngược…)
                         │
                         ▼
        Enconvo (Mac hoặc Enconvo Server trên Linux)
        └─ plugin teams_bot  ── POST /api/messages
              ├─ kiểm tra chữ ký Bot Framework (JWT)
              ├─ kiểm tra người gửi (Allowed users)
              ├─ agent/call ──▶ agent Enconvo (Trợ lý chính, Claude Code, …)
              └─ gửi câu trả lời về Teams (Bot Connector API)
```

## Tính năng

- **Một bot, nhiều agent:** đặt agent mặc định trong Settings. Mỗi cuộc trò chuyện tự chọn agent riêng bằng `/agent`. Có thể giới hạn danh sách agent được phép.
- **Ngữ cảnh theo từng nơi chat:**
  - Chat 1-1: một chat agent riêng cho mỗi người.
  - Group chat: một chat chung cho cả nhóm, mỗi tin ghi kèm tên người gửi.
  - Channel: một chat cho mỗi thread.

  Chi tiết ở [docs/conversations.md](docs/conversations.md).
- **@mention trong nhóm:** mặc định bot chỉ trả lời khi được @mention. Với quyền RSC và app được cài lại trong đúng nơi đó (chủ nhóm đồng ý quyền), Teams gửi bot **mọi tin** ở cả channel lẫn group chat, nên agent nhận kèm các tin không @mention nó chưa thấy làm ngữ cảnh. Đọc bù qua Microsoft Graph (khi được @mention và ở nền) vẫn giữ làm lưới an toàn cho tin tới lúc máy tắt, máy ngủ, tunnel đứt hoặc tin có trước khi cài bot. Chi tiết và cách kiểm ở [docs/conversations.md](docs/conversations.md#kiểm-một-nhóm-có-đang-nhận-đủ-tin-không).
- **Lưu mọi tin và tìm lại được:** mọi tin trong các chat có bot (kể cả tin không @mention, tin bot trả lời, file) được lưu vào SQLite. Agent tìm lại bằng từ khóa (có dấu hay không dấu) và theo nghĩa (embedding của Enconvo), trong chính cuộc trò chuyện đó. Tin xóa trên Teams cũng bị xóa khỏi kho. Chi tiết ở [docs/conversations.md](docs/conversations.md#kho-tin-và-tìm-kiếm).
- **Hỏi đáp với agent:** khi agent hỏi lại, bot đưa câu hỏi vào Teams. Người dùng trả lời bằng số thứ tự hoặc bằng lời.
- **An toàn:**
  - Kiểm tra chữ ký Microsoft trên mọi yêu cầu, từ chối yêu cầu giả.
  - Chỉ những người trong danh sách được phép mới dùng được bot.
  - Chặn tin nhắn từ tenant khác.
  - App Secret được lưu mã hóa.
- **Địa chỉ công khai không cố định trong mã:** điền vào ô **Public URL**. Plugin tự kiểm tra địa chỉ đó có tới đúng bot đang chạy không ([docs/public-url.md](docs/public-url.md)).
- **Tự chạy lại** khi Enconvo khởi động lại, nếu bot đang bật.

## Cài đặt nhanh

Cần có sẵn: Enconvo (macOS) hoặc Enconvo Server (Linux), Node.js 20 trở lên, và một Azure Bot. Chưa có Azure Bot thì làm theo [docs/azure-setup.md](docs/azure-setup.md).

1. Cài plugin từ mã nguồn:

   ```sh
   git clone https://github.com/hoangvantuan/enconvo-teams-bot.git
   cd enconvo-teams-bot
   npm install
   npm run build        # build và cài vào Enconvo đang chạy trên máy này
   ```

   Cách khác: tải `teams_bot-<version>.zip` ở mục Releases, rồi chạy `enconvo plugin install teams_bot-<version>.zip`.

2. Mở Enconvo, tìm lệnh **Start Teams Bot** và mở Settings của lệnh này. Điền:
   - **App ID**, **App Secret**, **Tenant ID**: lấy từ Azure Bot.
   - **Allowed users**: mã người dùng Microsoft Entra (object ID) của người được dùng bot. Người chưa có trong danh sách nhắn 1-1 cho bot sẽ nhận lại mã của chính họ.
   - **Public URL**: địa chỉ HTTPS mà Teams dùng để gửi tin tới bot.
3. Chạy **Start Teams Bot**. Kết quả hiện ra cho biết:
   - Địa chỉ cần đặt làm *Messaging endpoint* trên Azure Bot: `<Public URL>/api/messages`.
   - Public URL có tới đúng bot này không.
4. Tạo gói ứng dụng Teams rồi tải lên Teams: `npm run teams-app -- --app-id <App ID> --name "Tên bot"` (xem [docs/azure-setup.md](docs/azure-setup.md#5-cài-bot-vào-teams)).

Dừng bot: chạy **Stop Teams Bot**.

## Settings

| Setting | Mặc định | Ý nghĩa |
|---|---|---|
| App ID / App Secret / Tenant ID | — | Thông tin của Azure Bot. Bot dùng cho nhiều tổ chức (multi-tenant) thì để trống Tenant ID. |
| Default agent | Trợ lý chính | Agent trả lời khi cuộc trò chuyện chưa chọn agent khác. |
| Allowed agents | (tất cả) | Các agent được phép chọn bằng `/agent`, và Lead được phép trả lời ở nơi đã gắn Project (`/project`). |
| Allowed users | (trống = từ chối tất cả) | Object ID của người được dùng bot, ngăn cách bằng dấu phẩy. |
| Require @mention in groups and channels | Bật | Trong nhóm và channel, chỉ trả lời tin có @mention bot. Setting này chỉ quyết định bot có trả lời; nó không quyết định Teams gửi tin nào. |
| Auto-fetch group chat context | Bật | Đọc bù tin group chat bot bỏ lỡ qua Microsoft Graph: khi được @mention và ở nền. Tắt thì agent chỉ thấy những tin Teams gửi tới. Khi Teams đã gửi đủ tin, phần này chỉ còn che tin tới lúc máy tắt, máy ngủ, tunnel đứt; đọc dở vì chạm trần thì vòng nền đi nốt phần còn lại. |
| Messages to fetch from Teams | 50 | Số tin tối đa bot đọc từ Teams **mỗi lần**: tin group chat bỏ lỡ khi được @mention, phần đọc tiếp ở nền, và tin cũ agent tải về khi tìm. Tối đa 200. 0 = không đọc gì. Cần Tenant ID và quyền RSC. |
| Keep messages (days) | 0 | Số ngày giữ tin trong kho của plugin. 0 = giữ mãi. Chỉ xóa trong kho này; chat agent và Memory trong Enconvo vẫn giữ ([docs/conversations.md](docs/conversations.md#bộ-nhớ-dài-hạn-của-agent)). |
| Keep files (days) | 90 | Số ngày giữ file đã tải về; sau đó chỉ còn tên và link. 0 = giữ mãi. |
| New chat after idle hours | 0 | Sau bao nhiêu giờ không dùng thì tự bắt đầu chat mới. 0 = không bao giờ. |
| Public URL | — | Địa chỉ HTTPS công khai của bot, dùng để tự kiểm tra và hiện messaging endpoint. |
| Listen address / Port | `127.0.0.1` / `3978` | Nơi plugin lắng nghe trên máy. |
| Reverse SSH host / Server port | — / `3978` | Không bắt buộc. Plugin tự giữ một đường SSH ngược tới máy chủ có địa chỉ công khai ([docs/public-url.md](docs/public-url.md#cách-3-ssh-ngược-tới-một-máy-chủ-có-sẵn-địa-chỉ)). |

## Lệnh trong Teams

| Lệnh | Tác dụng |
|---|---|
| `/new` | Bắt đầu cuộc trò chuyện mới; agent đang chọn được giữ nguyên. |
| `/agents` | Xem các agent được phép (dấu ✅ là agent đang dùng). |
| `/agent <số hoặc tên>` | Chuyển agent cho cuộc trò chuyện này, đồng thời bắt đầu chat mới. |
| `/project` | Chỉ trong group chat và channel. `/project` xem các Project của Enconvo; `/project <số hoặc tên>` gắn group chat, hoặc cả channel (mọi thread), vào Project đó để Lead của Project trả lời; `/project off` gỡ gắn. Xem [Gắn group chat hoặc channel vào Project](docs/conversations.md#gắn-group-chat-hoặc-channel-vào-project). |
| `/status` | Xem agent đang dùng, nơi chat, cuộc trò chuyện đang tiếp tục hay chưa, số tin đã lưu (ở đây và tất cả); nơi đã gắn Project có thêm dòng **Project**; ở group chat và channel thêm dòng **Đọc mọi tin** cho biết quyền RSC đã được cấp chưa. |
| `/help` | Xem danh sách lệnh. |

Trong group chat và channel, @mention bot trước lệnh, ví dụ `@Kim /agents`.

## Lưu ý quan trọng

- **Bộ nhớ dài hạn của agent dùng chung cho mọi chat.** Plugin tách riêng chat cho từng cuộc trò chuyện. Nhưng nếu agent bật Memory (như Trợ lý chính), điều nó ghi nhớ từ chat này có thể xuất hiện ở chat khác, kể cả chat riêng của chủ máy. Khi dùng bot trong nhóm, nên tạo một agent riêng và tắt Memory cho agent đó.
- **Yêu cầu duyệt hành động rủi ro** (chạy lệnh, xóa file…) hiện trong Enconvo trên máy chạy bot, không hiện trong Teams.
- Mỗi Azure Bot chỉ có **một** messaging endpoint. Muốn chạy bot trên hai máy cùng lúc thì cần hai Azure Bot ([docs/public-url.md](docs/public-url.md#nhiều-máy-hoặc-đổi-máy)).

## Tài liệu

- [docs/azure-setup.md](docs/azure-setup.md): tạo Azure Bot và cài bot vào Teams.
- [docs/public-url.md](docs/public-url.md): đưa bot ra internet, đổi máy, chạy nhiều máy.
- [docs/conversations.md](docs/conversations.md): ngữ cảnh hội thoại trong từng loại chat, @mention, RSC, cách kiểm một nhóm có nhận đủ tin không.
- [docs/migrate-from-hermes.md](docs/migrate-from-hermes.md): chuyển từ Hermes Agent sang plugin này.
- [docs/development.md](docs/development.md): cấu trúc mã, kiểm thử, build, phát hành.
- [docs/troubleshooting.md](docs/troubleshooting.md): xử lý sự cố.

## Giấy phép

MIT. Xem [LICENSE](LICENSE).
