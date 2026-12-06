import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/orders',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    customer: 'cus_123',
    items: [{
      sku: 'A-1',
      quantity: 2
    }, {
      sku: 'B-2',
      quantity: 1
    }],
    paid: false,
    note: null,
    total: 1999
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
