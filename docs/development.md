# Phát triển

## Cấu trúc

```
src/
  teams_bot.ts            Lệnh "Start Teams Bot" (gọi route teams_bot/start)
  stop_teams_bot.ts       Lệnh "Stop Teams Bot"
  api/                    Local API routes: teams_bot/<tên file>
    start.ts  stop.ts  status.ts
    on_api_server_started.ts   Hook khởi động: bật lại bot nếu trước đó đang bật
  lib/
    teams.ts         Đọc activity của Teams: loại chat, @mention, làm sạch chữ, lệnh /…, ghép prompt. Không gọi mạng; có kiểm thử
    server.ts        HTTP listener POST /api/messages, xử lý từng tin, hàng đợi theo cuộc trò chuyện
    agent.ts         Gọi agent/call, giữ chat theo cuộc trò chuyện, ngữ cảnh chờ, chọn agent
    auth.ts          Kiểm tra JWT của Bot Framework và Entra ID (thư viện jose)
    connector.ts     Lấy token của bot và gửi tin hoặc "đang gõ" về Teams
    config.ts        Đọc Settings, ghi log
    tunnel.ts        SSH ngược (không bắt buộc)
    public-check.ts  Kiểm tra Public URL tới đúng bot đang chạy
test/teams.test.ts   Kiểm thử cho lib/teams.ts
teams-app/           Mẫu gói ứng dụng Teams (manifest và icon)
scripts/make-teams-app.mjs  Tạo gói ứng dụng Teams (.zip)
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
```

`status` trả về `running`, `listening`, `instanceId`, `lastActivityAt`, `lastError`, `messagesHandled`, `tunnel`, `defaultAgent`, `publicCheck`.

Log nằm ở `~/.cache/enconvo/logs/teams_bot.log`. Liên kết giữa cuộc trò chuyện và chat agent nằm ở `~/.config/enconvo/teams_bot/conversations.json`.

## Kiểm thử trọn luồng không cần Teams

`server.ts` có `setTransport()`, dùng để thay phần gửi tin về Teams, và `handleMessage()` được export. Một route tạm (không commit) có thể gọi `handleMessage(config, activity)` với activity giả rồi gom các câu trả lời. Cách này kiểm tra được lệnh `/…`, quyền người dùng, @mention, ngữ cảnh chờ và lời gọi agent thật, mà không cần App Secret. Bản 1.0.0 đã được thử theo cách này.

## Phát hành

1. Tăng `version` trong `package.json` và ghi `CHANGELOG.md`.
2. Chạy `npm test && npm run typecheck && npm run build && npm run validate`.
3. Đóng gói: `enconvo plugin pack` (gói lấy từ bản đã cài, nên phải build trước).
4. Tạo tag và release:
   ```sh
   git tag v<version> && git push --tags
   gh release create v<version> teams_bot-<version>.zip
   ```
5. Cập nhật một máy đang chạy: `enconvo plugin install teams_bot-<version>.zip`, rồi chạy **Start Teams Bot**.
