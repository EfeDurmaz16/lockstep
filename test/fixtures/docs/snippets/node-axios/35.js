import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/notes',
  headers: {'Content-Type': 'text/plain'},
  data: 'line one\nline two'
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
