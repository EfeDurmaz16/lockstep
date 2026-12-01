import axios from 'axios';

const options = {
  method: 'HEAD',
  url: 'https://api.example.com/v1/health',
  params: {verbose: '1'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
