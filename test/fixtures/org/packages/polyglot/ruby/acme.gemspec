Gem::Specification.new do |spec|
  spec.name = "acme"
  spec.version = Acme::VERSION
  spec.executables = ["acme"]
  spec.add_dependency "faraday", ">= 1.0"
end
