import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/notes',
  headers: {'Content-Type': 'application/json'},
  data: {
    text: 'She said "hi"\nthen left\ttab',
    path: 'C:\\Users\\ada'
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
