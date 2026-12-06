import axios from 'axios';

const options = {
  method: 'GET',
  url: 'https://api.example.com/v1/search',
  params: {q: 'hello world', filter: 'a&b=c'},
  headers: {Authorization: 'Bearer sk_test_123'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
