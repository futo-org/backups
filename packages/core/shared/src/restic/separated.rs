#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SeparatedArguments {
    arguments: Vec<String>,
    positional: Vec<String>,
}

impl SeparatedArguments {
    pub fn new(command: &[&str]) -> Self {
        let mut arguments: Vec<String> = command.iter().map(|part| (*part).to_owned()).collect();
        arguments.push("--json".into());
        Self { arguments, positional: Vec::new() }
    }

    pub fn flag(mut self, name: &str) -> Self {
        self.arguments.push(name.to_owned());
        self
    }

    pub fn option(mut self, name: &str, value: impl Into<String>) -> Self {
        self.arguments.push(name.to_owned());
        self.arguments.push(value.into());
        self
    }

    pub fn optional(self, name: &str, value: Option<impl ToString>) -> Self {
        match value {
            Some(value) => self.option(name, value.to_string()),
            None => self,
        }
    }

    pub fn repeated(self, name: &str, values: impl IntoIterator<Item = impl Into<String>>) -> Self {
        values.into_iter().fold(self, |arguments, value| arguments.option(name, value))
    }

    pub fn positional(mut self, values: impl IntoIterator<Item = impl Into<String>>) -> Self {
        self.positional.extend(values.into_iter().map(Into::into));
        self
    }

    pub fn build(mut self) -> Vec<String> {
        if !self.positional.is_empty() {
            self.arguments.push("--".into());
            self.arguments.append(&mut self.positional);
        }
        self.arguments
    }
}
