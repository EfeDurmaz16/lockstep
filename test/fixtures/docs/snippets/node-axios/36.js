import axios from 'axios';

const options = {
  method: 'PUT',
  url: 'https://api.example.com/v1/customers/cus_9',
  headers: {'Idempotency-Key': 'idem-123', Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    name: 'Grace'
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
