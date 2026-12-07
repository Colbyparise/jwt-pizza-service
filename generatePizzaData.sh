# Check if host is provided as a command line argument
if [ -z "$1" ]; then
  echo "Usage: $0 <host>"
  echo "Example: $0 http://localhost:3000"
  exit 1
fi
host=${1%/}

: "${JWT_PIZZA_ADMIN_PASSWORD:?Set JWT_PIZZA_ADMIN_PASSWORD}"
: "${JWT_PIZZA_DINER_PASSWORD:?Set JWT_PIZZA_DINER_PASSWORD}"
: "${JWT_PIZZA_FRANCHISEE_PASSWORD:?Set JWT_PIZZA_FRANCHISEE_PASSWORD}"

admin_body=$(jq -n --arg password "$JWT_PIZZA_ADMIN_PASSWORD" '{email: "a@jwt.com", password: $password}') || exit 1
response=$(curl -fsS -X PUT "$host/api/auth" -d "$admin_body" -H 'Content-Type: application/json') || exit 1
token=$(printf '%s' "$response" | jq -er '.token') || exit 1

# Add users
register_user() {
  body=$(jq -n --arg name "$1" --arg email "$2" --arg password "$3" '{name: $name, email: $email, password: $password}') || return 1
  curl -fsS -o /dev/null -X POST "$host/api/auth" -d "$body" -H 'Content-Type: application/json'
}

register_user 'pizza diner' d@jwt.com "$JWT_PIZZA_DINER_PASSWORD" || exit 1
register_user 'pizza franchisee' f@jwt.com "$JWT_PIZZA_FRANCHISEE_PASSWORD" || exit 1

# Add menu
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Veggie", "description": "A garden of delight", "image":"pizza1.png", "price": 0.0038 }'  -H "Authorization: Bearer $token"
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Pepperoni", "description": "Spicy treat", "image":"pizza2.png", "price": 0.0042 }'  -H "Authorization: Bearer $token"
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Margarita", "description": "Essential classic", "image":"pizza3.png", "price": 0.0042 }'  -H "Authorization: Bearer $token"
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Crusty", "description": "A dry mouthed favorite", "image":"pizza4.png", "price": 0.0028 }'  -H "Authorization: Bearer $token"
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Charred Leopard", "description": "For those with a darker side", "image":"pizza5.png", "price": 0.0099 }'  -H "Authorization: Bearer $token"

# Add franchise and store
curl -X POST $host/api/franchise -H 'Content-Type: application/json' -d '{"name": "pizzaPocket", "admins": [{"email": "f@jwt.com"}]}'  -H "Authorization: Bearer $token"
curl -X POST $host/api/franchise/1/store -H 'Content-Type: application/json' -d '{"franchiseId": 1, "name":"SLC"}'  -H "Authorization: Bearer $token"

echo "Database data generated"
