# Ngữ cảnh hội thoại

Mỗi cuộc trò chuyện Teams được gắn với **một chat của agent trong Enconvo**. Mọi tin trong cuộc trò chuyện đó đi tiếp vào cùng chat, nên agent nhớ được những gì đã nói trước. Liên kết giữa cuộc trò chuyện và chat được lưu trong kho tin `~/.config/enconvo/teams_bot/teams.db` (xem [Kho tin và tìm kiếm](#kho-tin-và-tìm-kiếm)).

## Theo từng nơi chat

| Nơi chat | Một chat agent ứng với | Bot nhận được tin nào | Agent thấy gì |
|---|---|---|---|
| Chat 1-1 với bot | Một người | Mọi tin | Đúng lời người đó viết |
| Group chat | Cả group chat (group chat của Teams không có thread) | Chỉ tin @mention bot. Có quyền RSC thì nhận mọi tin | `Tên người gửi: nội dung`, kèm các tin không @mention trước đó làm ngữ cảnh |
| Channel | Một thread: bài đăng gốc và các trả lời của nó | Chỉ tin @mention bot. Có quyền RSC thì nhận mọi tin trong channel | Như group chat, và mỗi thread tách riêng |

Một số chi tiết:

- **Chat 1-1:** bot luôn trả lời, không cần @mention.
- **Bài mới trong channel có @mention bot:** bài đó mở một thread mới, và bot trả lời trong thread đó. Mỗi trả lời @mention bot trong cùng thread sẽ tiếp tục cùng chat agent.
- **Hai thread khác nhau trong cùng channel** là hai chat agent tách biệt. Agent không thấy nội dung của thread kia.
- **Trong group chat**, mọi thành viên dùng chung một chat agent. Mỗi tin có tên người gửi ở đầu, để agent biết ai đang hỏi. Khi bắt đầu chat mới, agent được dặn rằng đây là cuộc trò chuyện nhiều người.

## Tin không @mention (cần quyền RSC)

Nếu không có quyền RSC, Teams **chỉ gửi cho bot những tin @mention bot**, nên bot không biết mọi người đã nói gì trước đó.

Gói ứng dụng Teams mặc định của `npm run teams-app` có hai quyền RSC: `ChannelMessage.Read.Group` cho channel và `ChatMessage.Read.Chat` cho group chat. Hai nơi này nhận tin khác nhau:

- **Channel:** Teams gửi cho bot mọi tin trong channel mà bot được thêm vào.
- **Group chat:** Teams vẫn chỉ gửi tin @mention bot, dù quyền đã được cấp (đã thử ngày 2026-12-04; hermes-teams cũng vậy). Vì thế, mỗi khi được @mention, bot tự đọc các tin nó bỏ lỡ qua Microsoft Graph, trước khi lưu tin @mention:
  - Bot đọc từ tin mới nhất trở về trước, dừng ở tin gần nhất của một người đã có trong kho. Tin nào đã có trong kho (so theo mã tin) thì bỏ qua.
  - Chat bot chưa từng thấy: bot đọc các tin gần nhất.
  - Mỗi lần đọc tối đa **Messages to fetch from Teams** tin (mặc định 50; 0 = tắt). Cần **Tenant ID** trong Settings và quyền RSC trong nhóm đó (`/status` có dòng **Đọc mọi tin: có**).
  - Nếu Graph lỗi, bot ghi WARN vào log và vẫn trả lời như bình thường.

Sau đó:

1. Mọi tin đều được lưu vào kho tin. Tin **không** @mention bot không được trả lời.
2. Khi có người @mention bot, agent nhận kèm các tin **nó chưa thấy** trong cuộc trò chuyện đó: các tin từ lần trả lời trước tới giờ, tối đa khoảng 8.000 ký tự (giữ các tin mới nhất), với ghi chú "Earlier messages in this conversation, not addressed to you". Tin cũ hơn thì agent tự tìm trong kho.
3. Chỉ @mention bot mà không viết gì: agent làm theo các tin trước đó, hoặc chào lại nếu không có gì để làm.
4. Muốn bot trả lời mọi tin mà không cần @mention, tắt **Require @mention in groups and channels**. Chỉ nên tắt trong nhóm nhỏ: mỗi tin đều tốn một lượt gọi agent.

Tin của người **không** có trong Allowed users vẫn được lưu và dùng làm ngữ cảnh, vì đó là nội dung thật của cuộc trò chuyện. Nhưng người đó không ra lệnh được cho bot: bot không trả lời khi họ @mention.

Nếu bot được thêm vào nhóm **trước khi** gói ứng dụng có quyền RSC, nhóm đó chưa cấp quyền: gỡ bot khỏi nhóm rồi thêm lại.

Agent cũng có thể tải tin **cũ hơn** tin cũ nhất trong kho của một group chat: route `teams_bot/history` với `load_from_teams: true` và `conversation`. Mỗi lần gọi tải tối đa **Messages to fetch from Teams** tin rồi mới tìm. Kết quả có `more_in_teams: true` nếu Teams còn tin cũ hơn.

## Kho tin và tìm kiếm

Plugin lưu vào một file SQLite, `~/.config/enconvo/teams_bot/teams.db`:

- Mọi tin bot nhận được (có hay không @mention) và mọi tin bot trả lời, kèm người gửi, thời gian, nơi chat, link tới tin trên Teams và dữ liệu gốc Teams gửi.
- **Tin sửa trên Teams** được cập nhật. **Tin xóa trên Teams** bị xóa nội dung, dữ liệu gốc và file; chỉ còn dấu "đã xóa". Việc này chỉ xảy ra khi Teams báo việc xóa cho bot; khi thử xóa bằng Graph API, Teams không báo.
- **File:** file gửi trong chat 1-1 và ảnh dán vào tin được tải về `~/.config/enconvo/teams_bot/files/` (tối đa 50 MB mỗi file) và đưa cho agent đọc. File chia sẻ trong nhóm hoặc channel nằm trên SharePoint: plugin chỉ lưu tên và link.
- **Thời hạn lưu:** *Keep messages (days)* (mặc định 0: giữ mãi) và *Keep files (days)* (mặc định 90: sau đó chỉ còn tên và link). Plugin dọn mỗi 6 giờ.

Agent tìm trong kho qua route `teams_bot/history` (skill `teams_bot` hướng dẫn agent cách dùng):

- **Theo từ khóa** (tìm kiếm toàn văn FTS5 của SQLite): gõ có dấu hay không dấu đều được, `đ` = `d`; tìm được cả một phần của từ (từ 3 ký tự). Lọc theo nơi chat, người gửi, ngày.
- **Theo nghĩa** (embedding): cứ khoảng 10 tin liên tiếp của một nơi chat được gộp thành một đoạn, rồi tính embedding bằng `embeddings/embed` của Enconvo (model embedding đang chọn trong Enconvo) ở chế độ nền. Câu hỏi "có bàn chuyện tăng giá không" tìm được đoạn viết "điều chỉnh đơn giá".
- Hai kết quả được gộp và xếp hạng chung. `around_id` cho xem các tin xung quanh một kết quả.
- `teams_bot/conversations` liệt kê các nơi chat đã lưu.

**Memory:** plugin không tự ghi Memory. Agent có bật Memory (như Trợ lý chính) tự ghi ý chốt như với mọi chat khác; mỗi tin gửi cho agent có kèm link Teams để ý chốt có nguồn. Lưu ý Memory dùng chung cho mọi agent và mọi chat.

## Bắt đầu lại

- `/new` bắt đầu chat agent mới. Agent đang chọn được giữ nguyên.
- `/agent <tên>` chuyển agent, đồng thời bắt đầu chat mới.
- **New chat after idle hours:** nếu cuộc trò chuyện im lặng lâu hơn số giờ này, tin kế tiếp tự mở chat mới. Mặc định 0: không bao giờ tự mở. Nên đặt khoảng 8–24 giờ cho group chat và channel, để chat agent không phình to; tin cũ vẫn tìm được trong kho.
- Nếu chat agent cũ không còn (bị xóa trong Enconvo), bot tự mở chat mới cho tin đó.

## Thứ tự và đồng thời

- Trong **một** cuộc trò chuyện, các tin được xử lý lần lượt theo thứ tự đến.
- Các cuộc trò chuyện **khác nhau** chạy song song.
- Bot trả lời Teams ngay khi nhận tin (Teams gửi lại tin nếu bot chậm quá khoảng 15 giây), rồi xử lý ở nền. Trong lúc agent làm, Teams hiện "đang gõ…".
- Một lượt có thời gian tối đa 30 phút. Quá thời gian đó, bot báo agent vẫn đang làm. Kết quả xem trong Enconvo.

## Agent hỏi lại

Khi agent cần người dùng trả lời một câu hỏi, bot gửi câu hỏi và các lựa chọn (nếu có) vào Teams. Tin kế tiếp trong cuộc trò chuyện được dùng làm câu trả lời. Có thể trả lời bằng số thứ tự lựa chọn hoặc bằng lời.

Yêu cầu **duyệt hành động rủi ro** (chạy lệnh, sửa file…) thì khác: nó luôn hiện trong Enconvo trên máy chạy bot, không hiện trong Teams.

## Bộ nhớ dài hạn của agent

Phần trên nói về ngữ cảnh **trong một chat**. Ngoài ra, nhiều agent (ví dụ Trợ lý chính) bật **Memory**. Memory là bộ nhớ dài hạn dùng chung cho **mọi chat** của Enconvo, kể cả chat riêng của chủ máy. Hậu quả:

- Điều agent ghi nhớ từ một group chat có thể xuất hiện trong thread hoặc chat khác.
- Agent có thể nhắc thông tin riêng của chủ máy trong một group chat.

Khi dùng bot ở nơi nhiều người cùng đọc:

1. Tạo một agent riêng cho Teams và **tắt Memory** cho agent đó.
2. Đặt agent này làm **Default agent**.
3. Giới hạn **Allowed agents** để mọi người không chuyển sang agent có quyền rộng hơn.

## Chưa hỗ trợ

- File, hình ảnh và thẻ (Adaptive Card) đính kèm trong tin Teams: bot chỉ đọc phần chữ.
- Bot chỉ trả lời bằng chữ (Markdown), không gửi file hay thẻ.
- Tin bị sửa hoặc bị xóa trong Teams không được cập nhật vào chat agent.
