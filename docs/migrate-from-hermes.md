# Chuyển từ Hermes Agent sang plugin này

Dùng khi bot Teams đang chạy qua gateway của Hermes Agent (`platforms.teams` trong `~/.hermes/config.yaml`), và bạn muốn plugin Enconvo nhận tin thay cho Hermes, mà không phải sửa Azure.

## Lấy thông tin bot từ Hermes

| Hermes (`~/.hermes/.env`) | Settings của plugin |
|---|---|
| `TEAMS_CLIENT_ID` | App ID |
| `TEAMS_CLIENT_SECRET` | App Secret |
| `TEAMS_TENANT_ID` | Tenant ID |
| `TEAMS_ALLOWED_USERS` | Allowed users |
| `TEAMS_REQUIRE_MENTION` | Require @mention in groups and channels |

## Các bước (khi plugin chạy trên cùng máy với Hermes)

1. Cài plugin và điền Settings. Tạm đặt **Port** khác `3978` (ví dụ `3979`) để chạy thử, vì Hermes đang giữ cổng 3978. Chạy **Start Teams Bot** để kiểm tra App Secret.
2. Sao lưu cấu hình Hermes: `cp ~/.hermes/config.yaml ~/.hermes/config.yaml.bak`.
3. Trong `~/.hermes/config.yaml`, đặt `platforms.teams.enabled: false`.
4. Khởi động lại gateway: `systemctl --user restart hermes-gateway`. Kiểm tra cổng đã trống: `ss -ltnp | grep 3978` không in ra gì.
5. Đặt **Port** của plugin về `3978`, rồi chạy lại **Start Teams Bot**.
6. Nhắn thử bot trong Teams.
7. Không bắt buộc, nên làm: cập nhật gói ứng dụng Teams để bot đọc được mọi tin trong group chat. Gói cũ của Hermes có thể chỉ có quyền đọc channel. Tạo gói mới với **cùng App ID** và `--app-version` cao hơn bản đang cài, tải lên dạng **Update**, rồi gỡ và thêm lại bot trong từng group chat ([azure-setup.md §5](azure-setup.md#5-cài-bot-vào-teams)).

Tunnel hoặc proxy đang trỏ tới `localhost:3978` vẫn giữ nguyên, và messaging endpoint trên Azure không đổi.

## Quay lại Hermes

1. Chạy **Stop Teams Bot**.
2. Chép bản sao lưu về: `cp ~/.hermes/config.yaml.bak ~/.hermes/config.yaml`.
3. Chạy `systemctl --user restart hermes-gateway`.
