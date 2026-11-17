def path_template(template, /, **kwargs):
    return template.format(**kwargs)


def maybe_transform(data, expected_type=None):
    return {key: value for key, value in data.items() if value is not omit}


class _Omit:
    def __bool__(self):
        return False


omit = _Omit()
