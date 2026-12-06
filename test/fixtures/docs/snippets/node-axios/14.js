import axios from 'axios';

const options = {
  method: 'HEAD',
  url: 'https://api.example.com/v1/files/file_1',
  headers: {Authorization: 'Bearer sk_test_123'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
