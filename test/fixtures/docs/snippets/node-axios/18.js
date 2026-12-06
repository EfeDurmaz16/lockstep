import axios from 'axios';

const options = {
  method: 'GET',
  url: 'https://api.example.com/v1/me',
  headers: {Authorization: 'Bearer sk_test_123', Accept: 'application/json', 'Accept-Language': 'en-US', 'X-Api-Version': '2024-01-01', 'Cache-Control': 'no-cache'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
