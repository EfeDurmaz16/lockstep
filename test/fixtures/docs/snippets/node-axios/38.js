import axios from 'axios';

const options = {
  method: 'GET',
  url: 'https://api.example.com/v1/me',
  headers: {Authorization: 'Basic dXNlcjpwYXNz'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
