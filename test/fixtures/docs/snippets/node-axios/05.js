import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/customers',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    name: 'Ada Lovelace',
    email: 'ada@example.com'
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
