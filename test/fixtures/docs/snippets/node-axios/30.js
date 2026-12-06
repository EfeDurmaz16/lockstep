import axios from 'axios';

const options = {
  method: 'DELETE',
  url: 'https://api.example.com/v1/sessions',
  params: {all: 'true'},
  headers: {Authorization: 'Bearer sk_test_123'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
