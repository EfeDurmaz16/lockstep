import axios from 'axios';

const options = {
  method: 'PATCH',
  url: 'https://api.example.com/v1/customers/cus_123',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    email: 'new@example.com'
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
