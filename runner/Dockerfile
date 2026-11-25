FROM eclipse-temurin:17-jdk AS build
WORKDIR /runner
COPY groovy-runner.jar CpiRunner.java ./
RUN javac -encoding UTF-8 -cp groovy-runner.jar CpiRunner.java

FROM eclipse-temurin:17-jre
WORKDIR /runner
COPY --from=build /runner/groovy-runner.jar /runner/CpiRunner.class ./
USER 65532:65532
ENTRYPOINT ["timeout", "--signal=KILL", "10s", "java", "-Xmx192m", "-XX:+UseSerialGC", "-XX:ActiveProcessorCount=1", "-Dfile.encoding=UTF-8", "-cp", ".:groovy-runner.jar", "CpiRunner"]
