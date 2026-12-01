import axios from 'axios';

const options = {
  method: 'GET',
  url: 'https://api.example.com/v1/customers',
  params: {limit: '10', starting_after: 'cus_1'},
  headers: {Accept: 'application/json', Authorization: 'Bearer sk_test_123'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
