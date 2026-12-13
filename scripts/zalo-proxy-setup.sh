#!/usr/bin/env bash
# ==============================================================
#  Cài trạm trung chuyển Zalo cho S HOUSE trên VPS Ubuntu (đặt tại Việt Nam)
#  Tên miền: zalo-api.trimitsu.com
#
#  Vì sao cần: Zalo chỉ trả số điện thoại / ID khách cho máy chủ có IP Việt Nam
#  (lỗi -501). Supabase chạy ở nước ngoài nên phải đi qua trạm này.
#
#  Trạm chỉ chuyển tiếp đúng 2 địa chỉ GET /v2.0/me và /v2.0/me/info tới graph.zalo.me,
#  và chỉ khi request mang đúng khóa bí mật (x-proxy-key). Mọi địa chỉ khác trả 404.
#  Không ghi log nội dung request.
#
#  Khóa bí mật được tạo NGẪU NHIÊN ngay trên VPS khi chạy script này.
# ==============================================================
set -euo pipefail
DOMAIN="zalo-api.trimitsu.com"

if [ "$(id -u)" -ne 0 ]; then echo "Hãy chạy bằng quyền root: sudo bash $0"; exit 1; fi

echo "==> Cài Caddy (máy chủ web tự cấp HTTPS)"
apt-get update -y
apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg openssl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y
apt-get install -y caddy

# Giữ khóa cũ nếu chạy lại script (để không phải cập nhật lại Supabase)
KEY_FILE=/etc/caddy/zalo-proxy.key
if [ ! -s "$KEY_FILE" ]; then
  openssl rand -hex 32 > "$KEY_FILE"
fi
chmod 600 "$KEY_FILE"
PROXY_KEY="$(cat "$KEY_FILE")"

echo "==> Ghi cấu hình trạm"
cat > /etc/caddy/Caddyfile <<EOF
${DOMAIN} {
	@zalo {
		method GET
		path /v2.0/me /v2.0/me/info
		header X-Proxy-Key "${PROXY_KEY}"
	}
	handle @zalo {
		request_header -X-Proxy-Key
		reverse_proxy https://graph.zalo.me {
			header_up Host graph.zalo.me
		}
	}
	handle {
		respond "Not found" 404
	}
}
EOF
chown root:caddy /etc/caddy/Caddyfile
chmod 640 /etc/caddy/Caddyfile

echo "==> Mở cổng 80/443 nếu tường lửa ufw đang bật"
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then ufw allow 80/tcp; ufw allow 443/tcp; fi

systemctl enable caddy
systemctl restart caddy
sleep 8

echo
echo "==> [Kiểm tra 1] Quốc gia của IP VPS (phải là VN):"
curl -s https://ipinfo.io/country || true
echo
echo "==> [Kiểm tra 2] Gọi Zalo qua trạm bằng token giả (mong đợi: lỗi 452 = trạm chạy đúng):"
curl -s -H "X-Proxy-Key: ${PROXY_KEY}" -H "access_token: test" "https://${DOMAIN}/v2.0/me?fields=id" \
  || echo "(Chưa gọi được qua HTTPS – có thể DNS chưa trỏ xong. Đợi 5-10 phút rồi chạy lại script.)"
echo
echo
echo "=============================================================="
echo " XONG PHẦN VPS. Bước cuối – chạy 2 lệnh sau trên MÁY TÍNH CỦA BẠN,"
echo " trong thư mục D:\\Dự án vibecoding\\house-website (KHÔNG gửi khóa này cho ai):"
echo
echo " npx supabase secrets set ZALO_PROXY_KEY=${PROXY_KEY} --project-ref ryemmcdnkugbxvraarkp"
echo " npx supabase secrets set ZALO_GRAPH_BASE=https://${DOMAIN} --project-ref ryemmcdnkugbxvraarkp"
echo "=============================================================="
