# syntax=docker/dockerfile:1
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build
COPY pom.xml ./
COPY src ./src
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp -DskipTests package

FROM eclipse-temurin:21-jre-jammy
RUN groupadd --gid 10001 lab && useradd --uid 10001 --gid lab -m lab \
    && install -d -m 0750 -o lab -g lab /data
WORKDIR /app
COPY --from=build /build/target/index-lab-*.jar /app/index-lab.jar
USER lab
EXPOSE 8080
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=65", "-jar", "/app/index-lab.jar"]
