import axios from 'axios';

const options = {
  method: 'GET',
  url: 'https://api.example.com/v1/customers/cus_123',
  headers: {'X-Request-Id': 'req-42'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
