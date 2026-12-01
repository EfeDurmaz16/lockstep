import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v2/orders/ord_9/items',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    sku: 'X',
    quantity: 1,
    options: {
      gift: true
    }
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
