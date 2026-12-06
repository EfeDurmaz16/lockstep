import axios from 'axios';

const options = {
  method: 'DELETE',
  url: 'https://api.example.com/v1/batch',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    ids: ['a', 'b', 'c']
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
