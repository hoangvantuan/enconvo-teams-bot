# Phát triển

## Cấu trúc

```
src/
  teams_bot.ts            Lệnh "Start Teams Bot" (gọi route teams_bot/start)
  stop_teams_bot.ts       Lệnh "Stop Teams Bot"
  api/                    Local API routes: teams_bot/<tên file>
    start.ts  stop.ts  status.ts
    history.ts       teams_bot/history: tìm trong kho của MỘT cuộc trò chuyện, tải thêm tin cũ từ Teams
    conversations.ts teams_bot/conversations: liệt kê các cuộc trò chuyện đã lưu
    on_api_server_started.ts   Hook khởi động: bật lại bot nếu trước đó đang bật
  lib/
    teams.ts         Đọc activity của Teams: loại chat, @mention, làm sạch chữ, lệnh /…, ghép prompt. Không gọi mạng; có kiểm thử
    server.ts        HTTP listener POST /api/messages, xử lý từng tin, hàng đợi theo cuộc trò chuyện
    agent.ts         Gọi agent/call, giữ chat theo cuộc trò chuyện, chọn agent
    store.ts         Kho tin SQLite (node:sqlite): tin, file, FTS5, đoạn và embedding, thời hạn lưu (có test)
    archive.ts       Nối kho với Teams và Enconvo: lưu tin và file, sửa/xóa, embedding chạy nền, tìm kiếm, đọc bù khi @mention
    backfill.ts      Đọc bù tin group chat Teams không gửi tới: lúc bot khởi động, sau khi máy ngủ dậy, và phần còn thiếu của khoảng trống dài hơn một lần đọc (có test)
    auth.ts          Kiểm tra JWT của Bot Framework và Entra ID (thư viện jose)
    connector.ts     Lấy token của bot và gửi tin hoặc "đang gõ" về Teams
    config.ts        Đọc Settings, ghi log
    tunnel.ts        SSH ngược (không bắt buộc)
    public-check.ts  Kiểm tra Public URL tới đúng bot đang chạy
test/                Kiểm thử: teams, store, backfill, flow (chạy handleMessage thật), history, config, connector
teams-app/           Mẫu gói ứng dụng Teams (manifest và icon)
scripts/make-teams-app.mjs  Tạo gói ứng dụng Teams (.zip)
.github/workflows/release.yml  CI: build và tạo release khi có commit vào main
```

Mỗi lệnh và mỗi route Enconvo chạy trong một Worker riêng. Riêng listener HTTP cần sống lâu, nên nó chạy trong tiến trình Local API server của Enconvo. Trạng thái của listener được giữ trên `globalThis`, để các route (`start`, `stop`, `status`) cùng thấy một listener dù mỗi route được bundle riêng.

## Lệnh

```sh
npm install
npm test             # kiểm thử (node:test qua tsx)
npm run typecheck    # tsc --noEmit
npm run build        # build và cài vào Enconvo đang chạy trên máy này
npm run dev          # build lại mỗi khi lưu file
npm run validate     # kiểm tra theo quy tắc của plugin store
npm run teams-app -- --app-id <App ID> --name "Tên bot"
```

Sau khi build lại, chạy **Start Teams Bot** (hoặc gọi route `teams_bot/start`) để listener nạp mã mới.

## Routes

```sh
curl -X POST http://localhost:54535/api/teams_bot/status -H 'Content-Type: application/json' -d '{}'
curl -X POST http://localhost:54535/api/teams_bot/start  -H 'Content-Type: application/json' -d '{}'
curl -X POST http://localhost:54535/api/teams_bot/stop   -H 'Content-Type: application/json' -d '{}'
curl -X POST http://localhost:54535/api/teams_bot/history -H 'Content-Type: application/json' \
  -d '{"query":"họp dự án","conversation":"19:abc@thread.v2"}'
curl -X POST http://localhost:54535/api/teams_bot/conversations -H 'Content-Type: application/json' -d '{}'
```

`history` bắt buộc có `conversation`: key của một cuộc trò chuyện (lấy ở `teams_bot/conversations`), chat id, hoặc một phần tên khớp đúng một cuộc trò chuyện. Thiếu tham số, hoặc tên khớp nhiều cuộc trò chuyện, thì route trả `mode: "refused"` kèm `note` và không tìm gì.

`status` trả về `running`, `listening`, `instanceId`, `lastActivityAt`, `lastError`, `messagesHandled`, `tunnel`, `defaultAgent`, `publicCheck`.

Log nằm ở `~/.cache/enconvo/logs/teams_bot.log`. Kho tin (tin, file, liên kết cuộc trò chuyện với chat agent) nằm ở `~/.config/enconvo/teams_bot/teams.db`; xem nhanh bằng `sqlite3 teams.db 'select count(*) from messages'`. Bản 1.0 lưu ở `conversations.json`; lần chạy đầu của 1.1 tự chuyển sang `teams.db` và đổi tên file cũ thành `conversations.json.migrated`.

`node:sqlite` được nạp bằng `process.getBuiltinModule` vì bộ đóng gói của Enconvo đổi `node:sqlite` thành `sqlite`. Chạy test bằng Node 22.13 trở lên (Node của Enconvo đã đủ).

## Kiểm thử trọn luồng không cần Teams

`server.ts` có `setTransport()`, dùng để thay phần gửi tin về Teams, và `handleMessage()` được export. Một route tạm (không commit) có thể gọi `handleMessage(config, activity)` với activity giả rồi gom các câu trả lời. Cách này kiểm tra được lệnh `/…`, quyền người dùng, @mention, ngữ cảnh chờ và lời gọi agent thật, mà không cần App Secret. Bản 1.0.0 đã được thử theo cách này.

Từ 1.3.0, bộ kiểm thử dùng thêm các seam cùng kiểu, mặc định vô hiệu nên không đổi hành vi thật: `setDeps()` (thay chỗ lưu tin và `fillChatGap`), `setStoreProvider()` (kho SQLite ở thư mục tạm), `setAgentRouteCaller()` (thay route `agent/call`). Nhờ vậy `test/flow.test.ts` chạy `handleMessage` thật cho cả luồng: câu hỏi mở, recap, đọc bù, rào prompt. Phần đọc Graph thay được bằng cách gán `globalThis.fetch` bằng hàm giả trong test (dùng ở `test/store.test.ts`, `test/backfill.test.ts`, `test/connector.test.ts`).

## Phát hành

Phát hành chạy tự động bằng GitHub Actions (`.github/workflows/release.yml`) mỗi khi có commit hoặc PR được merge vào `main`:

1. Chạy `npm ci`, `npm run typecheck`, `npm test`.
2. Build với một `HOME` riêng trong máy CI, rồi `npm run validate`.
3. Nén thư mục vừa build thành `teams_bot-<version>.zip` và đính kèm vào lần chạy (mục *Artifacts*).
4. Nếu chưa có release `v<version>`: tạo tag và release đó, kèm file zip, nội dung lấy từ mục `## <version>` trong `CHANGELOG.md`. Nếu release đã có: chỉ build, không tạo gì thêm.

Vì vậy, muốn ra bản mới thì:

1. Tăng `version` trong `package.json` và ghi mục `## <version> — <ngày>` trong `CHANGELOG.md`.
2. Merge vào `main`. Xem kết quả ở tab **Actions** và **Releases** trên GitHub.
3. Cập nhật một máy đang chạy: tải `teams_bot-<version>.zip` từ release, chạy `enconvo plugin install teams_bot-<version>.zip`, rồi chạy **Stop Teams Bot** và **Start Teams Bot**.
4. Nếu gói ứng dụng Teams cần đổi (quyền, tên, icon): tạo gói mới và tải lên dạng **Update** ([azure-setup.md §5](azure-setup.md#5-cài-bot-vào-teams)). Gói `.zip` không commit vào git.

Có thể chạy lại workflow bằng tay ở tab **Actions** (*Run workflow*). Build tay trên máy vẫn dùng được: `npm run build`, rồi `cd ~/.config/enconvo/extension && zip -qr teams_bot-<version>.zip teams_bot`.
