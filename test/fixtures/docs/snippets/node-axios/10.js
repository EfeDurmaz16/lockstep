import axios from 'axios';

const options = {
  method: 'PUT',
  url: 'https://api.example.com/v1/customers/cus_123',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    name: 'Ada',
    metadata: {
      tier: 'gold',
      score: 9.5
    }
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
